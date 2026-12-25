import { OrthographicCamera, type PerspectiveCamera } from 'three'
import type { PointMm } from '@sceneweave/core'

export type RenderCamera = PerspectiveCamera | OrthographicCamera
export type ProjectionMode = 'perspective' | 'ortho-topdown'

export interface OrthoViewport {
  centerMm: PointMm
  zoomPxPerM: number
  widthPx: number
  heightPx: number
}

export function configureTopDownCamera(camera: OrthographicCamera, viewport: OrthoViewport, bottom: number, top: number) {
  const { centerMm, zoomPxPerM, widthPx, heightPx } = viewport
  const halfWidth = widthPx / (2 * zoomPxPerM), halfHeight = heightPx / (2 * zoomPxPerM)
  const eyeY = top + 1
  camera.left = -halfWidth
  camera.right = halfWidth
  camera.top = halfHeight
  camera.bottom = -halfHeight
  camera.near = .05
  camera.far = Math.max(2, eyeY - bottom + 2)
  camera.position.set(centerMm.x / 1000, eyeY, centerMm.y / 1000)
  camera.up.set(0, 0, -1)
  camera.lookAt(camera.position.x, top, camera.position.z)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}
