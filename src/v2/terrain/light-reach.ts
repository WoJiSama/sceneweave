import { effectiveOpeningBlocksSight, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { padBounds, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'

const tau = Math.PI * 2

/** Radial line of sight at the active storey. Open doors and glass transmit
 * light. A wall behind a second opening still stops the ray. */
export function lightReach(view: Pick<WorldViewV2, 'walls'>) {
  const spans = view.walls.filter(w => w.blocksSight && w.heightMm > 0).flatMap(w => {
    const { startMm: a, endMm: b } = w
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
    if (!length) return []
    const openings = w.openings.filter(o => !effectiveOpeningBlocksSight(o))
      .toSorted((x, y) => x.centerOffsetMm - y.centerOffsetMm)
    const point = (d: number) => ({ x: a.x + dx * d / length, y: a.y + dy * d / length })
    let start = 0
    const pieces: { a: PointMm; b: PointMm; half: number }[] = []
    for (const opening of openings) {
      const end = Math.min(length, opening.centerOffsetMm - opening.widthMm / 2)
      if (end > start) pieces.push({ a: point(start), b: point(end), half: w.thicknessMm / 2 })
      start = Math.max(start, opening.centerOffsetMm + opening.widthMm / 2)
    }
    if (start < length) pieces.push({ a: point(start), b, half: w.thicknessMm / 2 })
    return pieces
  })
  const index = spatialIndex(spans, s => padBounds(segmentBounds(s.a, s.b), s.half))
  // All lamps on a floor share the radial samples. Only the directions are
  // reused. Distances still come from the filtered walls for this view.
  let rays: Float64Array | undefined
  return (center: PointMm, radius: number, steps: number) => {
    if (rays?.length !== steps * 2) {
      rays = new Float64Array(2 * steps)
      for (let i = 0; i < steps; i++) {
        const angle = i * tau / steps
        rays[2 * i] = Math.cos(angle)
        rays[2 * i + 1] = Math.sin(angle)
      }
    }
    const directions = rays
    const distances = new Float32Array(steps).fill(radius)
    index.search(pointBounds(center, radius), ({ a, b }) => {
      const dx = b.x - a.x, dy = b.y - a.y, ax = a.x - center.x, ay = a.y - center.y
      const cross = ax * dy - ay * dx
      for (let i = 0; i < steps; i++) {
        const x = directions[i * 2], y = directions[i * 2 + 1]
        const denominator = x * dy - y * dx
        if (Math.abs(denominator) < 1e-8) continue
        const d = cross / denominator
        if (d < 1 || d >= distances[i]) continue
        const t = (ax * y - ay * x) / denominator
        if (t >= 0 && t <= 1) distances[i] = d
      }
    })
    return distances
  }
}
