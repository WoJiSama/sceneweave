import {
  pointInResolvedMask, sameJsonValue, type AudienceSceneV2, type DerivedSpillV2, type PointMm, type SpatialQueryV2,
  type SpatialSurfaceKindV2, type WorldViewV2,
} from '@sceneweave/core'
import { createFluidField } from './fluid.js'
import { advance, dot, fluidRing, overlaps, type FluidRingEdge } from './fluid-geometry.js'
import { compileGeology, type GeologyV2 } from './geology.js'

function landingKind(kind: SpatialSurfaceKindV2): DerivedSpillV2['landingKind'] {
  if (kind === 'ground' || kind === 'water' || kind === 'ocean') return kind
  if (kind === 'floating-rock' || kind === 'rock' || kind.startsWith('excavation-')) return 'rock'
  return 'deck'
}

type Outlet = Pick<DerivedSpillV2, 'sourceAreaId' | 'sourceFloorId' | 'sourceElevationMm' | 'edgeMm'>
  & { outside: PointMm; velocity?: PointMm }

function firstLanding(query: SpatialQueryV2, view: WorldViewV2, outlet: Outlet) {
  const { outside, velocity, sourceElevationMm: level } = outlet
  const options = { excludeEntityId: outlet.sourceAreaId }
  const ocean = view.environment.globalWaterLevelMm
  if (ocean !== undefined && ocean >= level) return
  if (!velocity) {
    const from = { ...outside, elevationMm: level - 1 }
    const hit = query.traceSegment(from, { ...outside, elevationMm: -1_000_000 }, 'spill', options) ?? query.supportBelow(from, options)
    if (hit && hit.kind !== 'privacy-mask') return { landingKind: landingKind(hit.kind),
      landingElevationMm: Math.round(hit.pointMm.elevationMm), ...(hit.floorId && { landingFloorId: hit.floorId }) }
    return
  }
  // Ballistic motion in mm and seconds. Short chords near the lip resolve
  // overhangs. At speed the same tolerance needs fewer chords per metre.
  const [a, b] = outlet.edgeMm
  const lip = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const at = (t: number) => ({ ...advance(lip, velocity, t), elevationMm: level - 4905 * t * t })
  const offset = (p: PointMm) => ({ x: Math.round(p.x - lip.x), y: Math.round(p.y - lip.y) })
  let from = at(.001)
  for (let t = .1; from.elevationMm > -1_000_000; t += Math.min(.4, .1 + t * .04)) {
    const to = at(t)
    const hit = query.traceSegment(from, to, 'spill', options)
    if (hit?.kind === 'privacy-mask') return
    if (ocean !== undefined && from.elevationMm >= ocean && to.elevationMm <= ocean &&
      (!hit || hit.pointMm.elevationMm <= ocean)) {
      const p = at(Math.sqrt((level - ocean) / 4905))
      if (query.mediumAt({ ...p, elevationMm: ocean - 1 }) === 'water') {
        return { landingKind: 'ocean' as const, landingElevationMm: ocean, landingOffsetMm: offset(p) }
      }
    }
    if (hit) return { landingKind: landingKind(hit.kind), landingElevationMm: Math.round(hit.pointMm.elevationMm),
      landingOffsetMm: offset(hit.pointMm), ...(hit.floorId && { landingFloorId: hit.floorId }) }
    from = to
  }
}

const sourcesByRock = new WeakMap<GeologyV2, Map<string, { inputs: unknown; edges: Outlet[] }>>()

/** Glass can intercept an existing fall without changing the river which
 * feeds it. Keep just the numeric outlet sections on the filtered rock,
 * never the fluid solver, a landing, or a query from another projection. */
function outlets(view: WorldViewV2, geology: GeologyV2): Outlet[] {
  const sourceFloorId = view.floor.id
  const inputs = [view.floor, view.boundsMm, view.layers, view.terrainAreas, view.derivedRelations,
    view.props, view.paths, view.rooms, view.walls, view.buildings, view.privacyMasks, view.environment.stageMode]
  const cache = sourcesByRock.get(geology) ?? new Map()
  const last = cache.get(sourceFloorId)
  if (last && sameJsonValue(last.inputs, inputs)) return last.edges
  const outlines = geology.patchOutlines(sourceFloorId)
  if (!outlines.length || !view.terrainAreas.some(area => area.kind === 'water')) return []
  const field = createFluidField(view)
  const sources = field.areas.map(area => ({ area, ring: fluidRing(area.polygonMm) }))
  if (!sources.length) return []
  const result: Outlet[] = []
  function process(edge: FluidRingEdge, hole: boolean) {
    const stations = [0, edge.lengthMm]
    for (const source of sources) if (overlaps(source.ring.bounds, edge.bounds)) {
      source.ring.cuts(edge, t => { if (t > 0 && t < edge.lengthMm) stations.push(t) })
    }
    stations.sort((a, b) => a - b)
    const at = (s: number) => advance(edge.startMm, edge.flow, s)
    const outward = hole ? { x: -edge.outward.x, y: -edge.outward.y } : edge.outward
    for (let k = 1; k < stations.length; k++) {
      const a = stations[k - 1], b = stations[k]
      if (b - a < 1) continue
      const middle = at((a + b) / 2)
      const inside = advance(middle, outward, -5), outside = advance(middle, outward, 55)
      if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, inside))) continue
      const source = sources.find(item => item.ring.contains(inside))
      if (!source) continue
      const profile = field.profile(source.area)
      if (!profile || !profile.hasReliableFlow || profile.settings.speedMmPerSec <= 0) continue
      const level = profile.surfaceElevationMm
      const sourceBed = geology.terrainIntervalsAt(sourceFloorId, inside, 'host').findLast(s => s.bottomElevationMm < level)
      if (sourceBed?.bottom !== 'floating-rock' || geology.terrainIntervalsAt(sourceFloorId, outside, 'host')
        .some(s => s.bottomElevationMm < level && s.topElevationMm >= sourceBed.topElevationMm)) continue
      const sample = profile.sample(inside.x, inside.y)
      if (!sample.visible || dot(sample.flow, outward) <= .15 || sample.speedMmPerSec <= 0) continue
      const sourceAreaId = source.area.id, sourceElevationMm = profile.surfaceElevationMm
      const round = (p: PointMm) => ({ x: Math.round(p.x), y: Math.round(p.y) })
      const edgeMm = [round(at(a)), round(at(b))]
      if (hole) edgeMm.reverse()
      const velocity = profile.settings.liquid === 'water'
        ? { x: sample.flow.x * sample.speedMmPerSec, y: sample.flow.y * sample.speedMmPerSec } : undefined
      result.push({ sourceFloorId, sourceAreaId, sourceElevationMm, edgeMm, outside, velocity })
    }
  }
  for (const outline of outlines) for (const [i, points] of outline.entries()) {
    for (const edge of fluidRing(points).edges) process(edge, i > 0)
  }
  cache.set(sourceFloorId, { inputs, edges: result })
  sourcesByRock.set(geology, cache)
  return result
}

/** Cross-layer falls are independent of optional same-floor auto relations.
 * Derive from the filtered union outline so neither internal paint seams nor
 * closed pools create waterfalls. Nothing derived is persisted in the map. */
export function deriveSpills(scene: AudienceSceneV2, query: SpatialQueryV2): DerivedSpillV2[] {
  if (scene.audience !== query.audience) throw new Error('飞瀑需要同一受众的地形和碰撞查询。')
  const patches = scene.floors.filter(view => view.floor.terrainDomain === 'patches')
  if (!patches.length) return []
  const geology = compileGeology(scene)
  const falls: DerivedSpillV2[] = []
  for (const view of patches) for (const outlet of outlets(view, geology)) {
    const landing = firstLanding(query, view, outlet)
    if (landing && outlet.sourceElevationMm - landing.landingElevationMm >= 150) {
      const { sourceAreaId, sourceFloorId, sourceElevationMm, edgeMm } = outlet
      falls.push({ sourceAreaId, sourceFloorId, sourceElevationMm, edgeMm: edgeMm.map(p => ({ ...p })), ...landing })
    }
  }
  return falls
}
