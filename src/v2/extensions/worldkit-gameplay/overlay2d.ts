import type { PointMm, WorldViewV2 } from '@sceneweave/core'
import { filterWorldKitGameplayForAudience, worldKitMarkerColors, type WorldKitGameplayState } from './model.js'

const { portalCyan, portalViolet, triggerAmber } = worldKitMarkerColors

export interface WorldKitGameplay2DContext {
  canvas: CanvasRenderingContext2D
  view: WorldViewV2
  state: WorldKitGameplayState | undefined
  toScreen(pointMm: PointMm): { x: number; y: number }
  zoomPxPerM: number
}

export function drawWorldKitGameplay2D({ canvas, view, state, toScreen, zoomPxPerM }: WorldKitGameplay2DContext): void {
  if (!state) return
  const { portals, triggers } = filterWorldKitGameplayForAudience(state, view.audience)
  if (!portals.length && !triggers.length) return

  const pxPerMm = zoomPxPerM / 1000
  function ring(x: number, y: number, radius: number, color: string, glow: number) {
    canvas.beginPath()
    canvas.arc(x, y, radius, 0, 2 * Math.PI)
    canvas.strokeStyle = color
    canvas.shadowColor = color
    canvas.shadowBlur = glow
    canvas.stroke()
  }
  function label(text: string, x: number, y: number, color: string) {
    if (!text) return
    canvas.shadowBlur = 0
    canvas.strokeStyle = '#18121f'
    canvas.fillStyle = color
    canvas.strokeText(text, x, y)
    canvas.fillText(text, x, y)
  }

  canvas.save()
  try {
    canvas.font = '600 12px system-ui, sans-serif'
    canvas.textAlign = 'center'
    canvas.textBaseline = 'bottom'
    canvas.lineWidth = 2
    canvas.setLineDash([4, 4])
    for (const trigger of triggers) {
      const { x, y } = toScreen({ x: trigger.xMm, y: trigger.yMm })
      const radius = trigger.radiusMm * pxPerMm
      ring(x, y, radius, triggerAmber, 4)
      canvas.setLineDash([])
      label(trigger.label, x, y - radius - 5, triggerAmber)
      canvas.setLineDash([4, 4])
    }
    canvas.setLineDash([])
    for (const portal of portals) {
      const { x, y } = toScreen({ x: portal.xMm, y: portal.yMm })
      const radius = portal.radiusMm * pxPerMm
      ring(x, y, radius, portalCyan, 10)
      ring(x, y, radius * 0.83, portalViolet, 6)
      label(portal.label, x, y - radius - 5, portalCyan)
    }
  } finally {
    canvas.restore()
  }
}
