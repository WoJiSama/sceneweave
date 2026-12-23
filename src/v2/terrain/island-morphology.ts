import { polygonAreaMm2, projectFluidCenterlineSegmentMm, type PointMm } from '@sceneweave/core'
import { advance, clamp01, mix, spatialIndex, type FluidRing } from './fluid-geometry.js'
import { rockNoise } from './rock-mass-shared.js'

interface Maximum { point: PointMm; radius: number }
export interface IslandRoot extends Maximum { fraction: number }

const separation = (p: PointMm, q: PointMm) => Math.hypot(p.x - q.x, p.y - q.y)

/** Erode the distance field to separate lobes joined by a thin neck. The
 * lattice bounds the search cost. All depths use exact segment distances,
 * including the re-entrant edges of the coast and every interior shaft. */
function interior(outer: FluidRing, contains: (p: PointMm) => boolean, distance: (p: PointMm) => number) {
  const { x, y, width, height } = outer.bounds
  const step = Math.max(1, Math.max(width, height) / 64, Math.min(width, height) / 36)
  const nx = Math.floor(width / step / 2), ny = Math.floor(height / step / 2)
  const centre = { x: x + width / 2, y: y + height / 2 }
  const stride = 2 * nx + 2
  const cells = new Map<number, Maximum>()
  let largest = 0
  for (let i = -ny; i <= ny; i++) for (let j = -nx; j <= nx; j++) {
    const point = advance(centre, { x: j, y: i }, step)
    if (!contains(point)) continue
    const radius = distance(point)
    largest = Math.max(largest, radius)
    cells.set(i * stride + j, { point, radius })
  }
  const samples = [...cells.values()]
  const lobes: Maximum[] = []
  for (const [key, cell] of cells) {
    if (cell.radius < largest * .3 || !cell.radius) continue
    let peak = cell
    cells.delete(key)
    const todo = [key]
    while (todo.length) {
      const k = todo.pop()!
      for (const id of [k - 1, k + 1, k - stride, k + stride]) {
        const next = cells.get(id)
        if (!next || next.radius < largest * .3) continue
        cells.delete(id)
        todo.push(id)
        if (next.radius > peak.radius || (next.radius === peak.radius &&
          separation(next.point, centre) < separation(peak.point, centre))) peak = next
      }
    }
    lobes.push(peak)
  }
  return { samples, lobes: lobes.sort((a, b) => b.radius - a.radius) }
}

// The tapered sides join at the same height at either end of each band.
// A long medial axis must not become an equally deep horizontal ridge.
function flank(t: number) {
  if (t < .15) return mix(.21, .33, t / .15)
  if (t < .35) return mix(.33, .49, (t - .15) / .2)
  if (t < .72) return mix(.49, .645, (t - .35) / .37)
  return mix(.645, .69, (t - .72) / .28)
}

/** Shared plan-space envelope. Depth fractions are applied to the usable
 * vertical interval only after the shell / rotated rock has been fitted. */
export function islandMorphology([outer, ...holes]: readonly FluidRing[], seed: number) {
  const area = Math.abs(polygonAreaMm2(outer.points)) - holes.reduce((n, h) => n + Math.abs(polygonAreaMm2(h.points)), 0)
  const radius = Math.sqrt(Math.max(1, area) / Math.PI)
  const edges = spatialIndex([outer, ...holes].flatMap(r => r.edges), e => e.bounds)
  const contains = (p: PointMm) => outer.contains(p) && !holes.some(h => h.contains(p))
  const nearest = (p: PointMm) => edges.nearest(p, e => projectFluidCenterlineSegmentMm(e, p))
  const distance = (p: PointMm) => nearest(p)?.separationMm ?? 0
  const { samples, lobes } = interior(outer, contains, distance)
  const inradius = lobes[0]?.radius ?? radius
  // On wide, shallow landforms there is less height in which to seat a
  // block. Ease in the extra shell recess and denser sampling together.
  const shallowness = (depth: number) => clamp01((inradius - depth) / (.18 * inradius))
  const roots: IslandRoot[] = []
  // Displace within the inscribed disc. A seed can never move the root
  // through a bay or into a shaft even when the centroid lies offshore.
  const angle = (outer.bounds.height > outer.bounds.width ? Math.PI / 2 : 0)
    + (rockNoise(seed, 0) < .5 ? Math.PI : 0) + (rockNoise(seed, 1) - .5) * 1.35
  const axis = { x: Math.cos(angle), y: Math.sin(angle) }
  for (const lobe of lobes) {
    const offset = (.17 + .07 * rockNoise(seed, 2)) * lobe.radius * (lobes.length > 1 ? .5 : 1)
    const point = advance(lobe.point, axis, offset)
    roots.push({ point, radius: lobe.radius, fraction: .985 })
  }
  // Reserve distinct shoulders along a broad medial axis. Separated
  // maxima across necks take precedence over any extra shoulder.
  const count = Math.min(3, Math.ceil(radius / 9000))
  while (roots.length && roots.length < count) {
    let best: Maximum | undefined, score = -Infinity
    for (const sample of samples) {
      if (sample.radius < .64 * inradius) continue
      const d = Math.min(...roots.map(r => separation(sample.point, r.point))) / inradius
      if (d < .66) continue
      const value = sample.radius / inradius - .45 * Math.abs(d - .8)
      if (value > score) { best = sample; score = value }
    }
    if (!best) break
    roots.push({ point: best.point, radius: inradius, fraction: roots.length === 1 ? .8 : .76 })
  }

  function sample(p: PointMm, d = distance(p)) {
    // Blend back to the larger inradius outside a small lobe's own disc.
    // A nearest-centre assignment would put a step across the saddle.
    let local = inradius
    for (const lobe of lobes) local = Math.min(local, Math.max(lobe.radius, separation(lobe.point, p)))
    let inward = clamp01(d / local), cone = 0
    for (const root of roots) {
      const delta = separation(p, root.point)
      inward = Math.max(inward, d / (d + delta))
      cone = Math.max(cone, root.fraction - .96 * delta / root.radius)
    }
    const fraction = Math.max(flank(inward), Math.min(cone, .78 + (inward - .72) * 1.05))
    return { inward, fraction }
  }
  return { contains, distance, nearest, radius, inradius, roots, sample, shallowness }
}
