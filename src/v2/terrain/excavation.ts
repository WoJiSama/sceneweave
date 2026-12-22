import {
  createGroundSamplerMm, excavationArchProfile, excavationTopMm, getFluidSurfaceElevationMm, isLayerHidden, resolveFluidSettings,
  type BoundsMm, type Id, type PointMm, type SolidIntervalV2, type SpatialSurfaceHitV2,
  type TerrainExcavationV2, type WorldViewV2,
} from '@sceneweave/core'
import { terrainRange } from './analysis.js'
import { fluidRing, overlaps, pointBounds, spatialIndex } from './fluid-geometry.js'
import { groundPatches, type GroundPatch, type SupportLevel } from './floating.js'

export const epsilonMm = 1e-6
export type Height = (p: PointMm) => number
export type Cavity = ReturnType<typeof prepareCavity>
export type Host = ReturnType<typeof prepareHost>

export function prepareCavity(cavity: TerrainExcavationV2) {
  const ring = fluidRing(cavity.polygonMm)
  const profile = excavationArchProfile(cavity)
  const bottom = () => cavity.bottomElevationMm
  // Sample the very same arch stations as the editing constraints, once.
  // Each strip between two stations is affine, including the spring line.
  if (!profile) return { ring, cavity, bottom, top: () => excavationTopMm(cavity, ring.points[0]), profile }
  const { nx, ny, min, max, segments } = profile
  const heights = Array.from({ length: segments + 1 }, (_, i) => {
    const d = min + (max - min) * i / segments
    return excavationTopMm(cavity, { x: nx * d, y: ny * d })
  })
  function top(p: PointMm) {
    const u = Math.max(0, Math.min(segments, (nx * p.x + ny * p.y - min) / (max - min) * segments))
    const i = Math.min(segments - 1, Math.floor(u))
    return heights[i] + (heights[i + 1] - heights[i]) * (u - i)
  }
  return { ring, cavity, bottom, top, profile }
}

function stations(origin: number, samples: number, cell: number, step: number, start: number, length: number) {
  const entries = [start]
  // A small, high-resolution field may occupy only part of a large floor.
  // Keep every authored station even if the unpainted padding is coarser.
  function append(end: number) {
    const previous = entries.at(-1)!
    for (let i = previous + step; i < end; i += step) entries.push(i)
    if (end > previous) entries.push(end)
  }
  for (let i = 0; i < samples; i++) {
    const next = origin + i * cell
    if (next >= start + length) break
    if (next > start) append(next)
  }
  append(start + length)
  return entries
}

export function gridCell(values: number[], n: number) {
  let lo = 0, hi = values.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (n < values[mid]) hi = mid
    else lo = mid
  }
  return lo
}

/** World-aligned a-d split. Never query the bilinear interpolation inside a
 * cell: the walkable ridge, rendered slope and the cut line must coincide. */
function heightGrid(view: WorldViewV2, sample: Height) {
  const { x, y, width, height } = view.boundsMm
  const field = view.floor.heightfield
  const cell = field?.cellSizeMm ?? 500
  const step = Math.max(cell, Math.ceil(Math.max(width, height) / 256))
  const xs = stations(field?.originMm.x ?? x, field?.cols ?? 0, cell, step, x, width)
  const ys = stations(field?.originMm.y ?? y, field?.rows ?? 0, cell, step, y, height)
  const widthN = xs.length
  const points: PointMm[] = []
  const tops = new Float64Array(widthN * ys.length).fill(NaN)
  const bases = new Map<GroundPatch, Map<number, number>>()
  function point(i: number) {
    return points[i] ??= { x: xs[i % widthN], y: ys[Math.floor(i / widthN)] }
  }
  function heightAt(i: number, patch?: GroundPatch) {
    const top = Number.isNaN(tops[i]) ? (tops[i] = sample(point(i))) : tops[i]
    if (!patch) return top
    let values = bases.get(patch)
    if (!values) bases.set(patch, values = new Map())
    let level = values.get(i)
    if (level === undefined) values.set(i, level = patch.baseAtVertex(point(i), top, step * Math.SQRT2))
    return level
  }
  function plane(i: number, lower: boolean, patch?: GroundPatch) {
    const a = point(i), d = point(i + widthN + 1)
    const A = heightAt(i, patch), D = heightAt(i + widthN + 1, patch)
    const middle = heightAt(i + (lower ? widthN : 1), patch)
    const dx = (lower ? D - middle : middle - A) / (d.x - a.x)
    const dy = (lower ? middle - A : D - middle) / (d.y - a.y)
    return (p: PointMm) => A + dx * (p.x - a.x) + dy * (p.y - a.y)
  }
  function level(p: PointMm, patch?: GroundPatch) {
    const col = gridCell(xs, p.x), row = gridCell(ys, p.y)
    const u = (p.x - xs[col]) / (xs[col + 1] - xs[col]), v = (p.y - ys[row]) / (ys[row + 1] - ys[row])
    const i = row * widthN + col
    const A = heightAt(i, patch), D = heightAt(i + widthN + 1, patch)
    return v >= u ? A + v * (heightAt(i + widthN, patch) - A) + u * (D - heightAt(i + widthN, patch))
      : A + u * (heightAt(i + 1, patch) - A) + v * (D - heightAt(i + 1, patch))
  }
  return { xs, ys, step, point, heightAt, plane, level }
}

export function prepareHost(view: WorldViewV2, cavities: Cavity[], below: SupportLevel) {
  const { floor, boundsMm } = view
  const patchy = floor.terrainDomain === 'patches'
  const patches = patchy ? groundPatches(view, below) : []
  const patchIndex = spatialIndex(patches, patch => patch.rings[0].bounds)
  const cuts = cavities.filter(c => c.cavity.terrainFloorId === floor.id)
  const cavityIndex = spatialIndex(cuts, cut => cut.ring.bounds)
  const spaceIds = new Set(cavities.map(c => c.cavity.id))
  const rooms = view.rooms.filter(r => !(r.spaceId && spaceIds.has(r.spaceId)) && !isLayerHidden(view.layers, r.layerId))
  const terrainAreas = view.terrainAreas.filter(a => !(a.spaceId && spaceIds.has(a.spaceId)) && !isLayerHidden(view.layers, a.layerId))
    .map(area => area.kind === 'water' && (patchy || cuts.length || view.environment.landscape?.baseFloorId === floor.id)
      ? { ...area, elevationMm: Math.min(area.elevationMm, getFluidSurfaceElevationMm(view, area) - resolveFluidSettings(area).depthMm) }
      : area)
  const sample = createGroundSamplerMm({ ...view, rooms, terrainAreas })
  const grid = heightGrid(view, sample)

  // Conservative bounds on exposed faces, including all foundation blends,
  // water beds, gallery floors and suspended bases. A horizontal sight line
  // far below a floating patch should never cause it to be meshed.
  let low = floor.elevationMm, high = low
  const include = (h: number) => { low = Math.min(low, h); high = Math.max(high, h) }
  const { min, max } = terrainRange(floor.heightfield)
  include(floor.elevationMm + min)
  include(floor.elevationMm + max)
  for (const room of rooms) include(room.elevationMm)
  for (const area of terrainAreas) include(area.elevationMm)
  if (patchy) low -= patches.reduce((depth, p) => Math.max(depth, p.maxDepthMm), 0)
  else for (const cut of cuts) low = Math.min(low, cut.bottom())

  function patchAt(p: PointMm) {
    let match: GroundPatch | undefined
    if (patchy) patchIndex.search(pointBounds(p), patch => {
      if (patch.contains(p)) { match = patch; return true }
    })
    return match
  }

  function intervals(p: PointMm, stage: 'host' | 'excavated' = 'excavated'): SolidIntervalV2[] {
    if (!overlaps(boundsMm, pointBounds(p))) return []
    const patch = patchAt(p)
    if (patchy && !patch) return []
    const top = grid.level(p)
    const base = patch ? grid.level(p, patch) : -Infinity
    const first: SolidIntervalV2 = {
      floorId: floor.id, bottomElevationMm: base, topElevationMm: top,
      bottom: patch?.suspendedAt(p, top) ? 'floating-rock' : 'rock', top: 'ground',
      ...(patch && { entityId: sample.areaAt(p)?.id ?? patch.areaId, bottomEntityId: patch.areaId }),
    }
    if (!cuts.length || stage === 'host') return [first]
    const active: Cavity[] = []
    cavityIndex.search(pointBounds(p), cut => {
      if (cut.ring.contains(p)) active.push(cut)
    })
    if (!active.length) return [first]
    active.sort((a, b) => a.bottom() - b.bottom() || a.top(p) - b.top(p))
    const spans: SolidIntervalV2[] = []
    // Advancing the cursor over sorted voids subtracts their union. Crossing
    // a finite rock base leaves an opening, not an artificial tunnel floor.
    let start = base
    let ceiling: Id | undefined
    for (const cut of active) {
      const end = cut.top(p)
      if (end <= start + epsilonMm) continue
      if (cut.bottom() >= top - epsilonMm) break
      if (cut.bottom() > start + epsilonMm) spans.push({
        floorId: floor.id, bottomElevationMm: start, topElevationMm: cut.bottom(), entityId: cut.cavity.id,
        bottom: ceiling ? 'excavation-ceiling' : first.bottom, bottomEntityId: ceiling ?? first.bottomEntityId, top: 'excavation-floor',
      })
      start = end
      ceiling = cut.cavity.id
      if (start >= top - epsilonMm) return spans
    }
    if (ceiling) spans.push({ ...first, bottomElevationMm: start, bottom: 'excavation-ceiling', bottomEntityId: ceiling })
    else spans.push(first)
    return spans
  }

  function surface(p: PointMm): SpatialSurfaceHitV2 | undefined {
    const span = intervals(p).at(-1)
    if (!span) return
    const { xs, ys } = grid
    const col = gridCell(xs, p.x), row = gridCell(ys, p.y)
    const lower = (p.y - ys[row]) * (xs[col + 1] - xs[col]) >= (p.x - xs[col]) * (ys[row + 1] - ys[row])
    const level = grid.plane(row * xs.length + col, lower)
    const flat = span.top === 'excavation-floor'
    const dx = flat ? 0 : level(p) - level({ x: p.x + 1, y: p.y })
    const dy = flat ? 0 : level(p) - level({ x: p.x, y: p.y + 1 })
    const s = 1 / Math.hypot(dx, dy, 1)
    return { pointMm: { x: p.x, y: p.y, elevationMm: span.topElevationMm }, floorId: floor.id, kind: span.top,
      normal: { x: dx * s, y: dy * s, z: s },
      ...(span.entityId && { entityId: span.entityId }), ...(flat && { spaceId: span.entityId }) }
  }

  function candidates(bounds: BoundsMm) {
    const localPatches: GroundPatch[] = [], localCuts: Cavity[] = []
    patchIndex.search(bounds, item => { localPatches.push(item) })
    cavityIndex.search(bounds, item => { localCuts.push(item) })
    return { patches: localPatches, cuts: localCuts }
  }
  function intersectsCavity(bounds: BoundsMm) {
    return cavityIndex.search(bounds, () => true)
  }
  return { floor, boundsMm, low, high, grid, cuts, patches, patchy, sample, intervals, surface, candidates, patchAt, intersectsCavity }
}
