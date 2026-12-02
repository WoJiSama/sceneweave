import { polygonInside, polygonValid } from '../geometry/geometry.js'
import { reliefBounds } from '../geometry/terrain-relief.js'
import type { PointMm } from '../model/scene.js'
import { signedVisualArea } from '../visual/geometry.js'
import { terrainValueNoise } from './field.js'

const length = (a: PointMm, b: PointMm) => Math.hypot(a.x - b.x, a.y - b.y)
const mix = (a: PointMm, b: PointMm, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** A sketch encloses the working area. Round its corners and break long exposed sides at two scales. */
export function naturalTerrainOutline(sketch: readonly PointMm[], seed: string): PointMm[] {
  const ring = signedVisualArea([...sketch]) < 0 ? [...sketch].reverse() : [...sketch]
  if (!polygonValid(ring, false)) throw new Error('自然地形草稿需要有效的闭合轮廓。')
  const bounds = reliefBounds(ring), span = Math.min(bounds.width, bounds.height)
  const perimeter = ring.reduce((sum, a, i) => sum + length(a, ring[(i + 1) % ring.length]), 0)
  const pitch = Math.max(90, span / 17, perimeter / 96)
  if (ring.length > 96 || span < 140) return ring
  const corners = ring.map((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length]
    const reach = Math.min(length(a, p) * .34, length(p, b) * .34, span * .26)
    return { p, start: mix(p, a, reach / length(a, p)), end: mix(p, b, reach / length(p, b)) }
  })
  const sample = (strength: number) => {
    const points: PointMm[] = []
    const add = (p: PointMm) => {
      const rounded = { x: Math.round(p.x), y: Math.round(p.y) }
      if (!points.length || length(rounded, points[points.length - 1]) > 0) points.push(rounded)
    }
    for (const [i, { p, start, end }] of corners.entries()) {
      const next = corners[(i + 1) % corners.length].start
      const steps = Math.max(2, Math.ceil((length(start, p) + length(p, end)) / pitch))
      for (let k = 0; k < steps; k++) {
        const t = k / steps
        add(mix(mix(start, p, t), mix(p, end, t), t))
      }
      const side = length(end, next), intervals = Math.max(2, Math.ceil(side / pitch))
      const nx = (end.y - next.y) / side, ny = (next.x - end.x) / side
      for (let k = 0; k < intervals; k++) {
        const t = k / intervals, at = mix(end, next, t)
        const bend = terrainValueNoise(seed, 'sketch bays', at.x / (span * .24), at.y / (span * .24))
        const fleck = terrainValueNoise(seed, 'sketch seams', at.x / pitch, at.y / pitch)
        const inset = Math.min(span * .13, side * .18) * Math.sin(Math.PI * t) ** 2 * (.50 + .34 * bend + .16 * fleck) * strength
        add({ x: at.x + nx * inset, y: at.y + ny * inset })
      }
    }
    return points
  }
  for (const strength of [1, .35]) {
    const result = sample(strength)
    if (polygonValid(result, false) && polygonInside(result, ring)) return result
  }
  return ring
}
