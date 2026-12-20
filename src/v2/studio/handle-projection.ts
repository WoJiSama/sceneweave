import { useLayoutEffect, useState, type RefObject } from 'react'
import type { PointMm } from '@sceneweave/core'
import { screenToWorldMm, worldMmToScreen, type SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'

export interface HandleRuntime {
  engine: SceneweaveThreeEngine
  three: typeof import('three')
  projection: Pick<typeof import('@sceneweave/render-three'), 'projectRayToAxis' | 'projectRayToHorizontalPlane'>
}

export interface ProjectionInput {
  editor: RefObject<SceneweaveCanvas2DEditor | null>
  runtime?: HandleRuntime
}

export interface HandleProjection {
  width: number
  height: number
  project: (point: PointMm, elevationMm: number) => PointMm | null
  unproject: (position: PointMm, elevationMm: number) => PointMm | null
  verticalDelta: (point: PointMm, elevationMm: number, start: PointMm, current: PointMm) => number
}

function spaceProjection(runtime: HandleRuntime, width: number, height: number): HandleProjection {
  const { three, engine, projection } = runtime
  const camera = engine.getViewportCamera()
  camera.updateMatrixWorld()
  const cast = new three.Raycaster()
  function pointerRay({ x, y }: PointMm) {
    cast.setFromCamera(new three.Vector2(x / width * 2 - 1, 1 - y / height * 2), camera)
    return cast.ray
  }
  const world = (p: PointMm, mm: number) => new three.Vector3(p.x / 1000, mm / 1000, p.y / 1000)
  return {
    width, height,
    project(p, elevation) {
      const ndc = world(p, elevation).project(camera)
      if (Math.abs(ndc.z) > 1 || !Number.isFinite(ndc.x + ndc.y)) return null
      return { x: (1 + ndc.x) * width / 2, y: (1 - ndc.y) * height / 2 }
    },
    unproject(p, elevation) {
      const hit = projection.projectRayToHorizontalPlane(pointerRay(p), elevation / 1000)
      return hit && { x: Math.round(hit.x * 1000), y: Math.round(hit.z * 1000) }
    },
    verticalDelta(p, elevation, from, to) {
      const origin = world(p, elevation)
      const up = new three.Vector3(0, 1, 0)
      const a = projection.projectRayToAxis(pointerRay(from), origin, up)
      const b = projection.projectRayToAxis(pointerRay(to), origin, up)
      // A near-vertical top-down view cannot resolve a movement along the camera axis.
      if (a == null || b == null || Math.abs(cast.ray.direction.y) > .985) return Math.round((from.y - to.y) * 40)
      return Math.round((b - a) * 1000)
    },
  }
}

/** Overlays use CSS pixels on both surfaces and never enter the scene, capture or GLB. */
export function useHandleProjection({ editor, runtime }: ProjectionInput): HandleProjection | null {
  const [current, setCurrent] = useState<HandleProjection | null>(null)
  useLayoutEffect(() => {
    let frame = 0
    let unsubscribe: (() => void) | undefined
    let observer: ResizeObserver | undefined
    let last = ''
    function measure() {
      frame = 0
      if (runtime) {
        const camera = runtime.engine.getViewportCamera()
        const canvas = runtime.engine.getViewportCanvas()
        if (!canvas?.clientWidth || !canvas.clientHeight) return
        const { clientWidth: width, clientHeight: height } = canvas
        camera.updateMatrixWorld()
        const key = [width, height, runtime.engine.getViewportRevision(), ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].join()
        if (last === key) return
        last = key
        setCurrent(spaceProjection(runtime, width, height))
      } else {
        const view = editor.current?.getViewport()
        if (!view?.widthPx || !view.heightPx) return
        const key = [view.widthPx, view.heightPx, view.centerMm.x, view.centerMm.y, view.zoomPxPerM].join()
        if (last === key) return
        last = key
        setCurrent({
          width: view.widthPx, height: view.heightPx,
          project: p => worldMmToScreen(p, view),
          unproject: p => screenToWorldMm(p, view),
          verticalDelta: (_, __, from, to) => Math.round((from.y - to.y) * 1000 / Math.min(90, Math.max(22, view.zoomPxPerM))),
        })
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    frame = requestAnimationFrame(() => {
      const canvas = runtime?.engine.getViewportCanvas()
      if (canvas) {
        observer = new ResizeObserver(schedule)
        observer.observe(canvas)
      }
      unsubscribe = (runtime?.engine ?? editor.current)?.observeViewport(schedule)
      measure()
    })
    return () => {
      cancelAnimationFrame(frame)
      unsubscribe?.()
      observer?.disconnect()
    }
  }, [editor, runtime])
  return current
}
