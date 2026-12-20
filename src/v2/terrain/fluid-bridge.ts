import type { FluidBridgeDeck, PointMm } from '@sceneweave/core'
import { mix } from './fluid-geometry.js'

export { measureFluidBridgeDeckMm, type FluidBridgeDeck, type FluidBridgeGroundSampler, type FluidBridgePier } from '@sceneweave/core'

interface Vector3Mm { x: number; y: number; z: number }

function unit3({ x, y, z }: Vector3Mm): Vector3Mm {
  const length = Math.hypot(x, y, z) || 1
  return { x: x / length, y: y / length, z: z / length }
}

function cross3(a: Vector3Mm, b: Vector3Mm): Vector3Mm {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}

export function* bridgePlankCornersMm(deck: FluidBridgeDeck): Generator<Vector3Mm[]> {
  const spanMm = deck.lengthMm - 2 * deck.approachMm
  const count = Math.max(2, Math.min(384, Math.round(spanMm / 250)))
  const spacingMm = spanMm / count
  for (let i = 0; i < count; i++) {
    const stationMm = deck.approachMm + (i + 0.5) * spacingMm
    const front = deck.pointAt(stationMm + spacingMm / 2), rear = deck.pointAt(stationMm - spacingMm / 2)
    const long = unit3({ x: front.x - rear.x, y: front.elevationMm - rear.elevationMm, z: front.y - rear.y })
    const across = deck.acrossAt(stationMm)
    const up = unit3(cross3(long, { x: -across.x, y: 0, z: -across.y }))
    const side = unit3(cross3(up, long))
    const center = deck.pointAt(stationMm)
    const corners: Vector3Mm[] = []
    for (let i = 0; i < 8; i++) {
      const offsetMm = (i & 1 ? 0.5 : -0.5) * deck.widthMm
      const heightMm = i & 2 ? -85 : 0
      const forwardMm = (i & 4 ? 0.455 : -0.455) * spacingMm
      corners.push({ x: center.x + side.x * offsetMm + up.x * heightMm + long.x * forwardMm,
        y: center.elevationMm + side.y * offsetMm + up.y * heightMm + long.y * forwardMm,
        z: center.y + side.z * offsetMm + up.z * heightMm + long.z * forwardMm })
    }
    yield corners
  }
}

/** Intersect the oriented deck plank with the horizontal liquid surface. */
export function sliceBridgePlankMm(corners: Vector3Mm[], levelMm: number): PointMm[] {
  const points: PointMm[] = []
  const include = (point: PointMm) => {
    if (!points.some(test => Math.abs(test.x - point.x) < 1e-6 && Math.abs(test.y - point.y) < 1e-6)) points.push(point)
  }
  for (const [i, a] of corners.entries()) {
    if (a.y === levelMm) include({ x: a.x, y: a.z })
    for (const axis of [1, 2, 4]) {
      if ((i & axis) !== 0) continue
      const b = corners[i | axis]
      if ((a.y < levelMm && b.y > levelMm) || (a.y > levelMm && b.y < levelMm)) {
        const t = (levelMm - a.y) / (b.y - a.y)
        include({ x: mix(a.x, b.x, t), y: mix(a.z, b.z, t) })
      }
    }
  }
  if (points.length < 3) return []
  const center = points.reduce((sum, p) => ({ x: sum.x + p.x / points.length, y: sum.y + p.y / points.length }), { x: 0, y: 0 })
  return points.sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x))
}
