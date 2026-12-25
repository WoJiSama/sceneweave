import { useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import type { FloorV2, PointMm, TerrainHeightfieldV2, TerrainLandformStampV2 } from '@sceneweave/core'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import type { SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import { beginTerrainStroke, inspectTerrain, type TerrainAnalysis, type TerrainSculptConfig, type TerrainStroke } from '@sceneweave/terrain'

export type TerrainReading = ReturnType<typeof inspectTerrain>

interface GestureOptions {
  host: RefObject<HTMLDivElement | null>
  editor: RefObject<SceneweaveCanvas2DEditor | null>
  engine?: SceneweaveThreeEngine
  floor: FloorV2
  brush: TerrainSculptConfig
  analysis: TerrainAnalysis
  drag: boolean
  space: RefObject<boolean>
  onCommit: (heightfield: TerrainHeightfieldV2, landform?: TerrainLandformStampV2) => void
  onError: (message: string) => void
  onRead: (reading?: TerrainReading) => void
}

/** Catch an explicit paint drag before OrbitControls. Unmodified camera gestures keep their normal bindings. */
export function useTerrainGestures({ host, engine, floor, brush, analysis, drag, space, editor, onCommit, onError, onRead }: GestureOptions) {
  const commit = useEffectEvent(onCommit)
  const report = useEffectEvent(onError)
  const read = useEffectEvent(onRead)
  useLayoutEffect(() => () => engine?.setTerrainPreview(null), [engine])
  useLayoutEffect(() => {
    const element = host.current
    if (!element || !engine) return
    let active: { id: number; stroke: TerrainStroke; resumeOrbit?: () => void } | undefined
    let hoverFrame = 0
    const preview = (pointMm?: PointMm, draft?: TerrainHeightfieldV2) => {
      // The 2D canvas can be mounted or replaced while the same 3D tool stays active.
      const stroke = active && pointMm && draft ? { draft, pointMm, startMm: active.stroke.startMm } : undefined
      editor.current?.setTerrainPreview(stroke)
      engine.setTerrainPreview({ brush, analysis, pointMm, ...stroke })
      read(pointMm && inspectTerrain(draft ?? floor.heightfield, pointMm))
    }
    const cancelHover = () => { cancelAnimationFrame(hoverFrame); hoverFrame = 0 }
    const release = () => {
      cancelHover()
      const id = active?.id
      active?.resumeOrbit?.()
      active = undefined
      if (id !== undefined && element.hasPointerCapture(id)) element.releasePointerCapture(id)
    }
    const cancel = () => { release(); preview() }
    const pick = (event: PointerEvent) =>
      engine.pickPlacement(event.clientX, event.clientY, { mode: 'ground', sculpt: true })?.positionMm
    const down = (event: PointerEvent) => {
      cancelHover()
      const touch = event.pointerType === 'touch'
      if (active) {
        cancel()
        if (!touch) event.stopPropagation()
        return
      }
      if (!event.isPrimary || event.button !== 0 || !(drag || event.shiftKey) || event.altKey || space.current) return preview()
      event.preventDefault()
      // Touch events reach the canvas so a second finger can take over for pinch/pan.
      if (!touch) event.stopPropagation()
      const point = pick(event)
      if (!point) {
        preview()
        return report('请从地图内的地面起笔。')
      }
      try {
        const stroke = beginTerrainStroke(floor, point, brush)
        if (!touch) element.setPointerCapture(event.pointerId)
        active = { id: event.pointerId, stroke, resumeOrbit: touch ? engine.suspendSingleTouchOrbit() : undefined }
        preview(point, stroke.draft)
      } catch (error) {
        cancel()
        report(error instanceof Error ? error.message : '无法开始雕塑。')
      }
    }
    const move = (event: PointerEvent) => {
      if (active?.id === event.pointerId) {
        if (event.pointerType !== 'touch') event.stopPropagation()
        const point = pick(event)
        if (!point) return
        const draft = active.stroke.advance(point)
        preview(point, draft)
      } else if (!active && event.isPrimary && !event.buttons && event.pointerType !== 'touch') {
        cancelHover()
        hoverFrame = requestAnimationFrame(() => preview(pick(event)))
      }
    }
    const end = (event: PointerEvent) => {
      if (!active || event.pointerId !== active.id) return
      if (event.pointerType !== 'touch') event.stopPropagation()
      const { stroke } = active
      const point = event.type === 'pointerup' ? pick(event) : undefined
      const draft = point ? stroke.advance(point, true) : stroke.draft
      cancel()
      if (event.type === 'pointerup') {
        if (draft !== stroke.base) commit(draft, stroke.landform)
        else if (brush.mode === 'slope' || brush.mode === 'cliff') report('斜坡与悬崖笔刷需要按住拖出方向。')
      }
    }
    const leave = () => { if (!active) { cancelHover(); preview() } }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !active) return
      // Consume this Escape just like the 2D editor. A second press leaves the tool.
      event.preventDefault()
      cancel()
    }
    const controller = new AbortController()
    const options = { signal: controller.signal, capture: true }
    element.addEventListener('pointerdown', down, options)
    element.addEventListener('pointermove', move, options)
    element.addEventListener('pointerup', end, options)
    element.addEventListener('pointercancel', end, options)
    element.addEventListener('lostpointercapture', end, options)
    element.addEventListener('pointerleave', leave, options)
    element.addEventListener('wheel', leave, options)
    window.addEventListener('blur', cancel, options)
    window.addEventListener('keydown', keyDown, options)
    preview()
    return () => {
      controller.abort()
      release()
      editor.current?.setTerrainPreview()
      read()
    }
  }, [engine, host, floor, brush, analysis, drag, space, editor])
}
