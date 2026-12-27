import {
  createGroundSamplerMm, excavationArchProfile, excavationTopMm, getFluidSurfaceElevationMm, isLayerHidden, resolveFluidSettings,
  type BoundsMm, type SpatialNormalV2, type SpatialSurfaceKindV2, type Id, type PointMm, type SolidIntervalV2, type SpatialSurfaceHitV2,
  type TerrainExcavationV2, type WorldViewV2,
} from '@sceneweave/core'
import { terrainRange } from './analysis.js'
import { fluidRing, overlaps, pointBounds, spatialIndex } from './fluid-geometry.js'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { escarpmentPanelSteps, heightOn, normalOf, triangleBounds } from './escarpment.js'
import { groundPatches, prepareShellSteps, type GroundPatch, type SupportLevel } from './floating.js'
import { finishTerrain } from './steps.js'
import { gradeGeologicalShore } from './geological-shore.js'
import type { FloatingShell } from './floating-shell.js'
import type { GeologyV2 } from './geology.js'

export const epsilonMm = 1e-6
export type Height = (p: PointMm) => number
export type Cavity = ReturnType<typeof prepareCavity>
export type Host = ReturnType<typeof prepareHost>

// Rock fitting needs only the vertical limits. Keep this shortcut private
// to the exact geology that fitted the shell, never the document or ID.
type Contact = Pick<SolidIntervalV2, 'bottomElevationMm' | 'topElevationMm' | 'bottomEntityId'>
export const islandContacts = new WeakMap<GeologyV2, Map<Id, (p: PointMm) => Contact | undefined>>()

export function prepareCavity(cavity: TerrainExcavationV2) {
  const ring = fluidRing(cavity.polygonMm)
  const profile = excavationArchProfile(cavity)
  const bottom = () => cavity.bottomElevationMm
  // Sample the very same arch stations as the editing constraints, once.
  // Each strip between two stations is affine, including the spring line.
  if (!profile) {
    const level = excavationTopMm(cavity, ring.points[0])
    return { ring, cavity, bottom, top: () => level, profile }
  }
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
  // Most grids are uniform. Verify the estimated cell against the actual
  // stations so partial edges and irregular heightfields stay exact.
  const guess = Math.floor((n - values[0]) * hi / (values[hi] - values[0]))
  if (guess >= 0 && guess < hi && values[guess] <= n && n < values[guess + 1]) return guess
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
  // Use the same diagonal comparison and arithmetic as column(), even on
  // a fractional grid boundary. The shell's level() has a different order.
  function surfacePlane(p: PointMm, patch?: GroundPatch) {
    const col = gridCell(xs, p.x), row = gridCell(ys, p.y)
    const lower = (p.y - ys[row]) * (xs[col + 1] - xs[col]) >= (p.x - xs[col]) * (ys[row + 1] - ys[row])
    return plane(row * widthN + col, lower, patch)
  }
  return { xs, ys, step, point, heightAt, plane, level, surfacePlane, surfaceLevel: (p: PointMm) => surfacePlane(p)(p),
    samples: { xs, ys, levels: tops } }
}

// A long contour chord can cross a channel between its two endpoints.
// Bound the difference of both affine surfaces at all overlap vertices.
// Lower the shared contour knots only where necessary. No regular grid
// vertices are added to the island, even along an oblique river mouth.
function fitShellUnderSurface(shell: FloatingShell, grid: ReturnType<typeof heightGrid>, depth: number,
  below: SupportLevel, free: (face: GeologyFacetV2) => boolean) {
  const { xs, ys, point, heightAt } = grid
  function requiredDrop(face: GeologyFacetV2, checkClearance = false) {
    const { a, b, c } = face
    const box = triangleBounds(face)
    const x0 = gridCell(xs, box.x), x1 = gridCell(xs, box.x + box.width)
    const y0 = gridCell(ys, box.y), y1 = gridCell(ys, box.y + box.height)
    const max = Math.max(a.elevationMm, b.elevationMm, c.elevationMm) + 20
    const sample = heightOn(face)
    let lower = 0
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * xs.length + x, k = i + xs.length
      if (!checkClearance && Math.min(heightAt(i), heightAt(i + 1), heightAt(k), heightAt(k + 1)) >= max) continue
      for (const indices of [[i, i + 1, k + 1], [i, k + 1, k]]) {
        let poly: PointMm[] = [a, b, c]
        for (let side = 0; side < 3 && poly.length; side++) {
          const start = point(indices[side]), end = point(indices[(side + 1) % 3])
          const edge = (p: PointMm) => (end.x - start.x) * (p.y - start.y) - (end.y - start.y) * (p.x - start.x)
          const next: PointMm[] = []
          for (let j = 0; j < poly.length; j++) {
            const u = poly[j], v = poly[(j + 1) % poly.length], du = edge(u), dv = edge(v)
            if (du >= 0) next.push(u)
            if (du * dv < 0) next.push({ x: u.x + (v.x - u.x) * du / (du - dv), y: u.y + (v.y - u.y) * du / (du - dv) })
          }
          poly = next
        }
        const top = grid.plane(i, indices[1] === k + 1)
        for (const p of poly) {
          const z = sample(p), surface = top(p)
          if (checkClearance && (z < surface - depth - epsilonMm ||
            z < (below(p, surface, grid.step * Math.SQRT2) ?? -Infinity) + 2200 - epsilonMm)) return Infinity
          lower = Math.max(lower, z + 20 - surface)
        }
      }
    }
    return lower
  }
  // Fit the original knots first. A neighbouring channel can lower a shared
  // knot, invalidating a previously safe diagonal and its dihedral angle.
  const adjusted = new Set<PointMm>()
  for (const face of shell.beforeFlips ?? shell.faces) {
    const lower = requiredDrop(face)
    if (lower > epsilonMm) for (const p of [face.a, face.b, face.c]) {
      p.elevationMm -= lower
      adjusted.add(p)
    }
  }
  // Check both triangulations against mines and the complete overlap grid.
  // Reject locally if the new interpolation would need any further fitting.
  return shell.protect?.(face => adjusted.has(face.a) || adjusted.has(face.b) || adjusted.has(face.c)
    || !free(face) || requiredDrop(face, true) > epsilonMm) ?? shell
}

export interface BedPlane {
  kind: SpatialSurfaceKindV2
  value: Height
  normal: SpatialNormalV2
  entityId?: Id
  spaceId?: Id
  cliffId?: Id
  face?: GeologyFacetV2
}
export interface BedSpan { bottom?: BedPlane; top: BedPlane }

function incline(point: PointMm, height: Height, sign: number): SpatialNormalV2 {
  const h = height(point)
  const dx = h - height({ x: point.x + 1, y: point.y }), dy = h - height({ x: point.x, y: point.y + 1 })
  const s = sign / Math.hypot(dx, dy, 1)
  return { x: dx * s, y: dy * s, z: s }
}

export function prepareHost(...args: Parameters<typeof prepareHostSteps>) {
  return finishTerrain(prepareHostSteps(...args))
}

export function* prepareHostSteps(view: WorldViewV2, cavities: Cavity[], below: SupportLevel, legacySupportRisk?: (b: BoundsMm, minimum: number, maximum: number) => boolean) {
  const { floor, boundsMm } = view
  const patchy = floor.terrainDomain === 'patches'
  const patches = patchy ? groundPatches(view, below) : []
  const patchIndex = spatialIndex(patches, patch => patch.rings[0].bounds)
  const cuts = cavities.filter(c => c.cavity.terrainFloorId === floor.id)
  const cavityIndex = spatialIndex(cuts, cut => cut.ring.bounds)
  const spaceIds = new Set(cavities.map(c => c.cavity.id))
  const rooms = view.rooms.filter(r => r.supportElevationMm === undefined && !(r.spaceId && spaceIds.has(r.spaceId)) && !isLayerHidden(view.layers, r.layerId))
  const terrainAreas = view.terrainAreas.filter(a => !(a.spaceId && spaceIds.has(a.spaceId)) && !isLayerHidden(view.layers, a.layerId))
    .map(area => area.kind === 'water' && (patchy || cuts.length || view.environment.landscape?.baseFloorId === floor.id)
      ? { ...area, elevationMm: Math.min(area.elevationMm, getFluidSurfaceElevationMm(view, area) - resolveFluidSettings(area).depthMm) }
      : area)
  const sample = createGroundSamplerMm({ ...view, rooms, terrainAreas })
  const shore = patchy ? undefined : gradeGeologicalShore({ ...view, rooms, terrainAreas }, sample)
  const grid = heightGrid(view, shore?.ground ?? sample)
  const cliffs = (view.escarpments ?? []).filter(c => c.floorId === floor.id &&
    (view.audience !== 'player' || c.visibility === 'public') && !isLayerHidden(view.layers, c.layerId))
  const supported = patchy ? cliffs.filter(c => patches.some(p => c.spaceId && p.sourceAreaIds?.includes(c.spaceId))) : cliffs
  yield
  const relief = yield* escarpmentPanelSteps(supported, grid.level)
  const { min, max } = terrainRange(floor.heightfield)
  let lowBed = floor.elevationMm + min, highBed = floor.elevationMm + max
  for (const a of [...rooms, ...terrainAreas]) {
    lowBed = Math.min(lowBed, a.elevationMm)
    highBed = Math.max(highBed, a.elevationMm)
  }
  for (const patch of patches) {
    // Existing tunnels and narrow lower decks must keep their exact headroom.
    // Only new shells or safe old islands opt into a change of physical shape.
    const b = patch.rings[0].bounds
    const risk = cavityIndex.search(b, () => true) || legacySupportRisk?.(b, lowBed - patch.maxDepthMm, highBed)
    const shell = yield* prepareShellSteps(patch, grid.level, risk)
    yield
    if (shell) patch.shell = fitShellUnderSurface(shell, grid, patch.maxDepthMm, below, free)
  }

  // Keep broad, untouched surfaces in their own BVH. A mine only splits
  // triangles it actually reaches. The remaining shell keeps its original
  // topology even when a different part of the island is excavated.
  const broad = new Set<GeologyFacetV2>()
  const intact = new Set<GroundPatch>()
  function free(face: GeologyFacetV2) {
    const bounds = triangleBounds(face)
    const lo = Math.min(face.a.elevationMm, face.b.elevationMm, face.c.elevationMm)
    const hi = Math.max(face.a.elevationMm, face.b.elevationMm, face.c.elevationMm)
    return !cavityIndex.search(bounds, ({ cavity: c }) => hi >= c.bottomElevationMm &&
      lo <= c.bottomElevationMm + c.clearHeightMm + (c.ceiling?.kind === 'arch' ? c.ceiling.riseMm : 0))
  }
  for (const patch of patches) {
    if (!patch.shell) continue
    let whole = true
    for (const face of patch.shell.faces) {
      if (free(face) && !relief.index.search(triangleBounds(face), () => true)) broad.add(face)
      else whole = false
    }
    if (whole) intact.add(patch)
  }
  if (!patchy) for (const { face, level, bounds: b } of relief.panels) {
    if (!level || face.kind !== 'rock' || !free(face)) continue
    if (b.x >= boundsMm.x && b.y >= boundsMm.y && b.x + b.width <= boundsMm.x + boundsMm.width
        && b.y + b.height <= boundsMm.y + boundsMm.height) broad.add(face)
  }
  const broadIndex = spatialIndex([...broad], triangleBounds)

  // Conservative bounds on exposed faces, including all foundation blends,
  // water beds, gallery floors and suspended bases. A horizontal sight line
  // far below a floating patch should never cause it to be meshed.
  let low = floor.elevationMm, high = low
  const include = (h: number) => { low = Math.min(low, h); high = Math.max(high, h) }
  include(floor.elevationMm + min)
  include(floor.elevationMm + max)
  for (const room of rooms) include(room.elevationMm)
  for (const area of terrainAreas) include(area.elevationMm)
  for (const { face } of relief.panels) {
    include(face.a.elevationMm)
    include(face.b.elevationMm)
    include(face.c.elevationMm)
  }
  if (patchy) low -= patches.reduce((depth, p) => Math.max(depth, p.maxDepthMm), 0)
  else for (const cut of cuts) low = Math.min(low, cut.bottom())

  function patchAt(p: PointMm) {
    let match: GroundPatch | undefined
    if (patchy) patchIndex.search(pointBounds(p), patch => {
      if (patch.contains(p)) { match = patch; return true }
    })
    return match
  }

  // Without panels or tunnels the host and excavated columns coincide.
  // Use the same fitted plane (not barycentric interpolation) as column().
  const contact = patchy && !cuts.length && !relief.panels.length ? (p: PointMm): Contact | undefined => {
    if (!overlaps(boundsMm, pointBounds(p))) return
    const patch = patchAt(p)
    if (!patch) return
    const topElevationMm = grid.surfaceLevel(p)
    if (!patch.suspendedAt(p, topElevationMm)) return
    const tri = patch.shell?.faceAt(p)
    const bottomElevationMm = tri ? heightOn(tri)(p) : grid.surfacePlane(p, patch)(p)
    return { topElevationMm, bottomElevationMm, bottomEntityId: patch.areaId }
  } : undefined

  // A vertical line crosses the oriented panels in height order. Coplanar
  // neighbours can both own a station edge; emit its transition only once.
  function column(p: PointMm, stage: 'host' | 'excavated' = 'excavated', occupancyOnly = false): BedSpan[] {
    if (!overlaps(boundsMm, pointBounds(p))) return []
    const patch = patchAt(p)
    if (patchy && !patch && !relief.panels.length) return []
    const panels = relief.panels.length ? relief.at(p) : []
    let level: Height | undefined
    let bottom: BedPlane | undefined
    if (patch) {
      level = grid.surfacePlane(p)
      const tri = patch.shell?.faceAt(p)
      const value = tri ? heightOn(tri) : grid.surfacePlane(p, patch)
      bottom = { kind: patch.suspendedAt(p, level(p)) ? 'floating-rock' : 'rock',
        value, face: tri, entityId: patch.areaId, normal: tri ? normalOf(tri) : incline(p, value, -1) }
    }
    const solids: BedSpan[] = []
    let inside = true
    let owner: Id | undefined
    for (const panel of panels) {
      const positive = panel.normal.z > 0
      if (inside !== positive) continue
      const { kind, cliffId, entityId } = panel.face
      const get = panel.level!
      if (!occupancyOnly && entityId === undefined) owner ??= sample.areaAt(p)?.id ?? patch?.areaId
      const end: BedPlane = { value: get, face: panel.face, normal: panel.normal, kind, entityId: entityId ?? owner, cliffId }
      if (positive) {
        if (bottom ? bottom.value(p) < get(p) - epsilonMm : !patchy) solids.push({ bottom, top: end })
      } else if (!bottom || bottom.value(p) < get(p)) bottom = end
      inside = !inside
    }
    if (!panels.length && (!patchy || patch)) {
      level ??= grid.surfacePlane(p)
      const entityId = occupancyOnly ? undefined : sample.areaAt(p)?.id ?? patch?.areaId
      solids.push({ bottom, top: { value: level, kind: 'ground', entityId, normal: incline(p, level, 1) } })
    }
    return !cuts.length || stage === 'host' ? solids : excavate(p, solids)
  }

  function excavate(p: PointMm, solids: BedSpan[]) {
    const active: Cavity[] = []
    cavityIndex.search(pointBounds(p), cut => {
      if (cut.ring.contains(p)) active.push(cut)
    })
    if (!active.length) return solids
    if (active.length > 1) active.sort((a, b) => a.bottom() - b.bottom() || a.top(p) - b.top(p))
    const result: BedSpan[] = []
    // Subtract the union of voids from each finite/infinite rock interval.
    for (const span of solids) {
      let base = span.bottom, start = base?.value(p) ?? -Infinity
      const top = span.top.value(p)
      for (const cut of active) {
        const end = cut.top(p)
        if (end <= start + epsilonMm) continue
        if (cut.bottom() >= top - epsilonMm) break
        const id = cut.cavity.id
        if (cut.bottom() > start + epsilonMm) result.push({ bottom: base, top: {
          kind: 'excavation-floor', value: cut.bottom, normal: { x: 0, y: 0, z: 1 }, entityId: id, spaceId: id,
        } })
        start = end
        if (start >= top - epsilonMm) break
        base = { kind: 'excavation-ceiling', value: cut.top, normal: incline(p, cut.top, -1), entityId: id, spaceId: id }
      }
      if (start < top - epsilonMm) result.push({ bottom: base, top: span.top })
    }
    return result
  }

  function intervals(p: PointMm, stage: 'host' | 'excavated' = 'excavated'): SolidIntervalV2[] {
    return column(p, stage).map(({ bottom, top }) => ({
      floorId: floor.id, bottomElevationMm: bottom?.value(p) ?? -Infinity, topElevationMm: top.value(p),
      bottom: bottom?.kind ?? 'rock', top: top.kind, topNormal: top.normal, bottomNormal: bottom?.normal,
      entityId: top.entityId, bottomEntityId: bottom?.entityId, topCliffId: top.cliffId, bottomCliffId: bottom?.cliffId,
    }))
  }

  // Outcrops require bare, continuous terrain. A covering cliff can only
  // leave a named panel or a cut floor, even when its apron is 'ground'.
  // At a tunnel keep the whole subtraction, including the rock's underside.
  function slopeGround(p: PointMm, normal = true) {
    const b = pointBounds(p)
    if (!overlaps(boundsMm, b)) return
    if (relief.panels.length && relief.index.search(pointBounds(p, epsilonMm), panel => panel.covers(p))) return
    if (patchy || cuts.length && cavityIndex.search(b, cut => cut.ring.contains(p))) {
      const span = intervals(p).at(-1)
      if (span?.top === 'ground' && span.topCliffId === undefined) return span
      return
    }
    const plane = grid.surfacePlane(p)
    return { bottomElevationMm: -Infinity, topElevationMm: plane(p), entityId: sample.areaAt(p)?.id,
      topNormal: normal ? incline(p, plane, 1) : undefined }
  }

  function surface(p: PointMm): SpatialSurfaceHitV2 | undefined {
    const plane = column(p).at(-1)?.top
    if (!plane) return
    return { pointMm: { x: p.x, y: p.y, elevationMm: plane.value(p) }, floorId: floor.id, kind: plane.kind,
      normal: plane.normal, ...(plane.entityId && { entityId: plane.entityId }), ...(plane.spaceId && { spaceId: plane.spaceId }) }
  }

  const empty = { patches: [] as GroundPatch[], cuts: [] as Cavity[] }
  function candidates(bounds: BoundsMm) {
    if (!patches.length && !cuts.length) return empty
    const localPatches: GroundPatch[] = [], localCuts: Cavity[] = []
    if (patches.length) patchIndex.search(bounds, item => { localPatches.push(item) })
    if (cuts.length) cavityIndex.search(bounds, item => { localCuts.push(item) })
    return { patches: localPatches, cuts: localCuts }
  }
  function intersectsCavity(bounds: BoundsMm) {
    return cavityIndex.search(bounds, () => true)
  }
  // A cell clear of every edge of one cut and with a corner inside it
  // is wholly excavated. Even a concave notch or an arch cannot block
  // a segment strictly between the cut floor and the spring line.
  function insideCavity(bounds: BoundsMm, low: number, high: number) {
    return cavityIndex.search(bounds, ({ cavity, ring }) => cavity.bottomElevationMm < low &&
      cavity.bottomElevationMm + cavity.clearHeightMm > high &&
      !ring.index.search(bounds, () => true) && ring.contains(bounds))
  }
  return { floor, boundsMm, low, high, grid, relief, broad, broadIndex, intact, column, excavate, cuts, patches, patchy, sample, shore,
    intervals, surface, candidates, contact, patchAt, intersectsCavity, insideCavity, slopeGround }
}
