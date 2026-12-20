import clipping, { type MultiPolygon, type Pair, type Polygon, type Ring } from 'polygon-clipping'
import { hasNonZeroHeightfield, measurePathDeckMm, type BoundsMm, type PathV2, type PointMm, type TerrainAreaV2, type WorldViewV2 } from '@sceneweave/core'
import { projectRoadEndsMm, roadLandingsMm } from './road-ends.js'

type Source = PathV2 | TerrainAreaV2
interface Paving {
  pieces: Map<Source, MultiPolygon>
  surfaces: { source: Source; polygons: MultiPolygon }[]
  footprint: MultiPolygon
  coveredJunctions: Set<string>
}

const pair = (point: PointMm): Pair => [point.x, point.y]
const cache = new WeakMap<WorldViewV2, Paving>()

// End town streets at the receiving threshold, bridge or kerb. Round caps on
// short door approaches would extend several hundred millimetres into the street.
function streetOutline(path: PathV2, landings: ReturnType<typeof roadLandingsMm>, bounds: BoundsMm): Ring {
  const deck = measurePathDeckMm(path)
  if (!deck) return []
  const ends = projectRoadEndsMm(path, landings)
  const left = deck.corners.map(section => pair(section.left))
  const right = deck.corners.map(section => pair(section.right))
  for (const [index, end] of (ends ?? []).entries()) {
    // An arched bridge has a raised deck, but its ramp lands at street level.
    // Turn the cut to the ramp normal so an angled path neither protrudes nor leaves a wedge of turf.
    const ramp = landings.find(l => l.bridge && l.centerMm.x === end.centerMm.x && l.centerMm.y === end.centerMm.y
      && l.inward.x * end.outward.x + l.inward.y * end.outward.y > .86)
    if (ramp) {
      const { x, y } = ramp.inward
      const half = Math.min(path.widthMm / 2, ramp.halfWidthMm) * (index ? 1 : -1)
      const taper = Math.min(650, deck.lengthMm / 4)
      for (const [side, sign] of [[left, 1], [right, -1]] as const) {
        const point = side[index ? side.length - 1 : 0]
        point[0] -= end.outward.x * taper
        point[1] -= end.outward.y * taper
        const lip: Pair = [end.centerMm.x - y * half * sign, end.centerMm.y + x * half * sign]
        if (index) side.push(lip)
        else side.unshift(lip)
      }
      continue
    }
    if (!end.join) {
      // Continue near-edge streets to the map cut, without moving their editable centreline.
      const { x, y } = end.outward
      const axis = Math.abs(x) > Math.abs(y) ? 0 : 1
      const along = axis ? y : x
      const boundary = axis ? bounds.y + (y > 0 ? bounds.height : 0) : bounds.x + (x > 0 ? bounds.width : 0)
      const gap = (boundary - (axis ? end.centerMm.y : end.centerMm.x)) / along
      if (gap >= 0 && gap <= path.widthMm * .625) {
        for (const side of [left, right]) {
          const point = side[index ? side.length - 1 : 0]
          point[1 - axis] += (boundary - point[axis]) * (axis ? x : y) / along
          point[axis] = boundary
        }
      }
      continue
    }
    const { centerMm, across, halfWidthMm } = end.join
    const width = Math.min(path.widthMm / 2, halfWidthMm)
    const edge = (side: number): Pair => [centerMm.x + side * across.x * width, centerMm.y + side * across.y * width]
    if (index === 0) {
      left.unshift(edge(1))
      right.unshift(edge(-1))
    } else {
      left.push(edge(1))
      right.push(edge(-1))
    }
  }
  return [...left, ...right.reverse()]
}

/** Partition a flat town once per filtered view. The plan paints continuous
 * surfaces while 3D retains one selectable owner for each part of a street. */
export function townPavingMm(view: WorldViewV2): Paving | undefined {
  if (!view.paths.some(p => p.kind === 'road' && p.townSurface) || (view.floor.nature && view.floor.nature.enabled !== false)
    || hasNonZeroHeightfield(view.floor.heightfield) || view.environment.stageMode === 'landscape'
    || view.terrainAreas.some(area => area.kind === 'ground' && area.elevationMm !== view.floor.elevationMm)) return
  const cached = cache.get(view)
  if (cached) return cached
  const eligible = (s: Source) => s.townSurface && !s.surfaceAssetRef && s.elevationMm === view.floor.elevationMm
  const roads = view.paths.filter(p => p.kind === 'road' && eligible(p))
    .sort((a, b) => b.widthMm - a.widthMm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (!roads.length) return
  const sidewalks = view.terrainAreas.filter(a => a.kind === 'ground' && eligible(a) && !a.textureAssetId &&
    (a.material === 'path-cobble' || a.material === 'path-gravel')).sort((a, b) => b.priority - a.priority)
  const landings = roadLandingsMm(view)
  const pieces = new Map<Source, MultiPolygon>()
  const groups = new Map<string, { source: Source; polygons: MultiPolygon }>()
  const claimed: { minX: number; minY: number; maxX: number; maxY: number; shape: Polygon; key: string }[] = []
  for (const source of [...roads, ...sidewalks]) {
    const ring = 'polygonMm' in source ? source.polygonMm.map(pair) : streetOutline(source, landings, view.floor.boundsMm)
      .map(([x, y]): Pair => [Math.round(x), Math.round(y)])
    if (ring.length < 3) continue
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [x, y] of ring) {
      minX = Math.min(x, minX)
      minY = Math.min(y, minY)
      maxX = Math.max(x, maxX)
      maxY = Math.max(y, maxY)
    }
    const covers = claimed.filter(c => c.maxX > minX && c.minX < maxX && c.maxY > minY && c.minY < maxY)
    const key = JSON.stringify([source.packId ?? view.packId, source.material])
    const visible = clipping.difference([ring], ...covers.map(c => c.shape))
    claimed.push({ minX, minY, maxX, maxY, shape: [ring], key })
    pieces.set(source, visible)
    if (!visible.length) continue
    const group = groups.get(key) ?? { source, polygons: [] as MultiPolygon }
    // Union the original outlines. Rejoining pieces cut along the very same
    // kerb would reintroduce nearly coincident floating point intersections.
    const other = covers.filter(c => c.key !== key)
    group.polygons.push(...(other.length ? clipping.difference([ring], ...other.map(c => c.shape)) : [[ring]]))
    groups.set(key, group)
  }
  const surfaces = [...groups.values()].map(({ source, polygons }) => ({ source, polygons: clipping.union(polygons) }))
  const footprint = surfaces.length === 1 ? surfaces[0].polygons : clipping.union(claimed.map(c => c.shape))
  const streetIds = new Set(roads.filter(path => pieces.has(path)).map(path => path.id))
  const coveredJunctions = new Set((view.derivedRelations?.junctions ?? [])
    .filter(j => j.sourcePathIds.length && j.sourcePathIds.every(id => streetIds.has(id))).map(j => j.id))
  const result = { pieces, surfaces, footprint, coveredJunctions }
  cache.set(view, result)
  return result
}
