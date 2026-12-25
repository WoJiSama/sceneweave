import {
  compileEnclosures, isLayerHidden, type AudienceSceneV2, type BoundsMm, type EnvironmentV2, type Id, type PointMm,
  type SolidIntervalV2, type SpatialMediumV2, type SpatialNormalV2, type SpatialQueryOptionsV2, type SpatialQueryV2,
  type SpatialScopeV2, type SpatialSurfaceHitV2, type SpatialSurfaceKindV2, type SpatialTraceHitV2,
  type TracePurposeV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { bindGeologyToView, compileGeology, compileGeologySteps, resolveSupportedFloorSteps } from './geology.js'
import { finishTerrain } from './steps.js'
import { fluidRing, padBounds, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'
import { deriveSpills } from './spills.js'
import { facetsOf, interpolateSpace, spatialSolids, surfaceBlocks, traceSolid } from './spatial-solids.js'
import { capsuleSweep, type Contact } from './spatial-sweep.js'
import { hasRockMassHosts } from './rock-mass-eligibility.js'
import { compileRockMassPlan } from './rock-mass.js'
import { projectionGeology, sameProjection } from './terrain-projection.js'

const up = { x: 0, y: 0, z: 1 }
const down = { x: 0, y: 0, z: -1 }
const length = (a: WorldPointMm, b: WorldPointMm) => Math.hypot(b.x - a.x, b.y - a.y, b.elevationMm - a.elevationMm)
const inside = (z: number, span: SolidIntervalV2) => z > span.bottomElevationMm && z < span.topElevationMm
const blockage = new Set<SpatialSurfaceKindV2>(['wall', 'prop', 'privacy-mask', 'glass'])
const prepared = new WeakMap<AudienceSceneV2, AudienceSceneV2>()
const originals = new WeakMap<AudienceSceneV2, AudienceSceneV2>()
const projections = new WeakMap<WorldViewV2['floor'], WeakRef<AudienceSceneV2>>()
interface QueryIndexes {
  query?: SpatialQueryV2
  solids?: ReturnType<typeof spatialSolids>
  rocks?: ReturnType<typeof structuralRocks>
}
const cache = new WeakMap<AudienceSceneV2, Map<string, QueryIndexes>>()

function structuralRocks(scene: AudienceSceneV2, views: readonly WorldViewV2[]) {
  const parts: Parameters<typeof facetsOf>[0][] = []
  for (const view of views) {
    if (!hasRockMassHosts(view)) continue
    for (const rock of compileRockMassPlan(view, scene).instances) {
      if (rock.role !== 'structural') continue
      const { minX: x, minY: y, maxX, maxY, minElevationMm: low, maxElevationMm: high } = rock.proxyMm
      const ring = fluidRing([{ x, y }, { x: maxX, y }, { x: maxX, y: maxY }, { x, y: maxY }])
      parts.push({ kind: 'rock', floorId: rock.floorId, entityId: rock.id, rings: [ring],
        bottom: () => low, top: () => high, normal: up })
    }
  }
  return spatialIndex(parts, part => part.rings[0].bounds)
}

/** Only accepts audience projections. A single layer can still use hidden
 * support, rock and spill landings without displaying any ghost geometry. */
export function prepareSpatialScene(input: AudienceSceneV2): AudienceSceneV2 {
  return finishTerrain(prepareSpatialSceneSteps(input))
}

/** Yield only between complete geometry operations, before publishing the scene. */
export function* prepareSpatialSceneSteps(input: AudienceSceneV2): Generator<void, AudienceSceneV2> {
  const previous = prepared.get(input)
  if (previous) return previous
  // A floor reference only locates a candidate. Verify the complete ordered
  // projection before sharing any preparation, including the spill targets.
  const anchor = input.floors[0]?.floor
  const candidate = anchor && projections.get(anchor)?.deref()
  if (candidate) {
    const raw = originals.get(candidate) ?? candidate
    const matching = sameProjection(candidate, input) ? candidate : sameProjection(raw, input) ? raw : undefined
    if (matching) {
      const field = compileGeology(matching)
      for (const view of input.floors) bindGeologyToView(view, field)
      projectionGeology.set(input, field)
      prepared.set(input, candidate)
      return candidate
    }
  }
  const scene = yield* resolveSupportedFloorSteps(input)
  const geology = yield* compileGeologySteps(scene)
  const ready = prepared.get(input)
  if (ready) return ready
  let result = scene
  if (scene.floors.some(view => view.floor.terrainDomain === 'patches' && view.terrainAreas.some(a => a.kind === 'water'))) {
    // Falls land on the original hosts. Only the completed spill paths
    // constrain rock placement, so this temporary query has no proxies.
    const query = buildQuery(scene, undefined, true)
    const spills = deriveSpills(scene, query)
    if (spills.length) {
      result = { ...scene, floors: scene.floors.map(view => {
        const local = spills.filter(spill => spill.sourceFloorId === view.floor.id)
        if (!local.length) return view
        const withFalls = { ...view, spills: local }
        bindGeologyToView(withFalls, geology)
        return withFalls
      }) }
      projectionGeology.set(result, geology)
    }
    // The temporary world query excludes rock proxies. Only spills changed,
    // and spatialSolids reads no spills. Keep its exact building/deck index.
    const solids = cache.get(scene)?.get('spills')?.solids
    if (solids) cache.set(result, new Map([['*', { solids }]]))
  }
  prepared.set(input, result)
  prepared.set(result, result)
  originals.set(result, input)
  if (anchor) projections.set(anchor, new WeakRef(result))
  return result
}

/** Environment-only host integrations can update the water level without
 * applying foundation offsets a second time or keeping obsolete spill ends. */
export function spatialSceneWithEnvironment(scene: AudienceSceneV2, environment: EnvironmentV2) {
  const source = originals.get(scene) ?? scene
  return prepareSpatialScene({ ...source, environment, floors: source.floors.map(v => ({ ...v, environment })) })
}

function sceneBounds(views: readonly WorldViewV2[]): BoundsMm {
  if (!views.length) return { x: 0, y: 0, width: 0, height: 0 }
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const { boundsMm: b } of views) {
    x = Math.min(x, b.x)
    y = Math.min(y, b.y)
    maxX = Math.max(maxX, b.x + b.width)
    maxY = Math.max(maxY, b.y + b.height)
  }
  return { x, y, width: maxX - x, height: maxY - y }
}

type Source = { floorId?: Id; entityId?: Id; spaceId?: Id; kind: SpatialSurfaceKindV2 }
function surface(src: Source, p: PointMm, elevationMm: number, normal: SpatialNormalV2): SpatialSurfaceHitV2 {
  return { kind: src.kind, ...(src.floorId && { floorId: src.floorId }), ...(src.entityId && { entityId: src.entityId }),
    ...(src.spaceId && { spaceId: src.spaceId }), pointMm: { x: p.x, y: p.y, elevationMm }, normal }
}

export function compileSpatialQuery(input: AudienceSceneV2, scope?: SpatialScopeV2): SpatialQueryV2 {
  return buildQuery(prepareSpatialScene(input), scope)
}

/** Editor contact checks use authored solids and geological host intervals. */
export function compileEditingSupportQuery(input: AudienceSceneV2): SpatialQueryV2 {
  return buildQuery(prepareSpatialScene(input), undefined, false, true)
}

function buildQuery(scene: AudienceSceneV2, scope?: SpatialScopeV2, forSpills = false, forSupport = false): SpatialQueryV2 {
  const all = !scope || scope.composition === 'world'
  const key = forSupport ? 'editing-support' : forSpills ? 'spills' : all ? '*' : 'floor:' + scope.activeFloorId
  const queries = cache.get(scene) ?? new Map<string, QueryIndexes>()
  const indexes: QueryIndexes = queries.get(key) ?? {}
  if (indexes.query) return indexes.query
  if (scene.floors.some(v => v.audience !== scene.audience || v.sourceId !== scene.sourceId)) {
    throw new Error('空间查询不能跨工程或受众复用')
  }
  const views = all ? scene.floors : scene.floors.filter(v => v.floor.id === scope.activeFloorId)
  const active = views[0]
  if (!all && !active) throw new Error('所选空间楼层不可访问')
  const geology = compileGeology(scene)
  const masks = scene.audience === 'player' ? (all ? scene.privacyVolumes : active.privacyVolumes ?? []) : []
  const ocean = scene.environment.globalWaterLevelMm
  const floorById = new Map(views.map(v => [v.floor.id, v]))
  const enclosures = scene.enclosures.filter(item => {
    const view = floorById.get(item.floorId)
    return view && !isLayerHidden(view.layers, item.layerId) && (scene.audience === 'gm' || item.visibility === 'public')
  })
  const field = compileEnclosures(enclosures, ocean)
  const glass = new Map(enclosures.map(e => [e.id, e]))
  const hostIds = scene.floors.filter(view => view.floor.terrainDomain !== 'none').map(view => view.floor.id)
  const cutById = new Map(scene.excavations.map(cut => [cut.id, cut]))
  const hostsByFloor = new Map(scene.floors.map(view => [view.floor.id, new Set([view.floor.id,
    view.floor.surfaceHostFloorId, ...scene.excavations.filter(c => c.floorId === view.floor.id).map(c => c.terrainFloorId)])]))
  const relevantHost = (id: Id, opt?: SpatialQueryOptionsV2) => (all || hostsByFloor.get(active.floor.id)?.has(id))
    && (!opt?.floorId || hostsByFloor.get(opt.floorId)?.has(id))
  const relevant = (item: Source, opt?: SpatialQueryOptionsV2) => !opt
    || ((!opt.excludeEntityId || item.entityId !== opt.excludeEntityId)
      && (!opt.spaceId || !item.spaceId || item.spaceId === opt.spaceId)
      && (!opt.floorId || item.floorId === opt.floorId || item.kind === 'privacy-mask'))
  // Match the same host scope as excavated terrain, including a hidden
  // support floor behind a single editing layer. Never walk on box tops.
  function rocks(bounds: BoundsMm, opt: SpatialQueryOptionsV2 | undefined,
    visit: (part: Parameters<typeof facetsOf>[0]) => void) {
    if (forSpills || forSupport) return
    indexes.rocks ??= structuralRocks(scene, scene.floors.filter(v => relevantHost(v.floor.id)))
    indexes.rocks.search(bounds, part => {
      if (relevantHost(part.floorId, opt) && opt?.excludeEntityId !== part.entityId) visit(part)
    })
  }
  // A sky-only scene never pays to prepare all object footprints.
  function solids() {
    return indexes.solids ??= spatialSolids(views, masks, geology, forSupport)
  }

  function intervals(p: PointMm, options?: SpatialQueryOptionsV2) {
    const result: SolidIntervalV2[] = []
    for (const id of hostIds) {
      if (!relevantHost(id, options)) continue
      for (const span of geology.terrainIntervalsAt(id, p, 'excavated')) {
        if (!options?.excludeEntityId || span.entityId !== options.excludeEntityId) result.push(span)
      }
    }
    rocks(pointBounds(p), options, part => {
      result.push({ bottomElevationMm: part.bottom(p), topElevationMm: part.top(p), bottom: 'rock', top: 'rock',
        floorId: part.floorId, entityId: part.entityId, bottomEntityId: part.entityId })
    })
    solids().at(p, part => {
      if (part.kind === 'water' || !relevant(part, options)) return
      result.push({ bottomElevationMm: part.bottom(p), topElevationMm: part.top(p), bottom: part.kind, top: part.kind,
        floorId: part.floorId, entityId: part.entityId, topNormal: part.normal, bottomNormal: part.bottomNormal })
    })
    return result.sort((a, b) => a.bottomElevationMm - b.bottomElevationMm || a.topElevationMm - b.topElevationMm)
  }

  function vertical(p: WorldPointMm, above: boolean, opt?: SpatialQueryOptionsV2 & { maxDropMm?: number; maxRiseMm?: number }) {
    let best: SpatialSurfaceHitV2 | undefined
    const limit = p.elevationMm + (above ? 0 : opt?.maxRiseMm ?? 0)
    const consider = (src: Source, level: number, normal: SpatialNormalV2) => {
      if (!Number.isFinite(level) || (!above && blockage.has(src.kind))) return
      if (above ? level < limit || (best && level >= best.pointMm.elevationMm)
        : level > limit || limit - level > (opt?.maxDropMm ?? Infinity) + (opt?.maxRiseMm ?? 0)
          || (best && level < best.pointMm.elevationMm)) return
      best = surface(src, p, level, normal)
    }
    for (const id of hostIds) {
      if (!relevantHost(id, opt)) continue
      for (const span of geology.terrainIntervalsAt(id, p, 'excavated')) {
        const entityId = above ? span.bottomEntityId : span.entityId
        if (opt?.excludeEntityId && entityId === opt.excludeEntityId) continue
        const kind = above ? span.bottom : span.top
        const level = above ? span.bottomElevationMm : span.topElevationMm
        const cut = entityId && cutById.get(entityId)
        const normal = above ? span.bottomNormal ?? down : span.topNormal ?? up
        consider({ floorId: span.floorId, entityId, kind, ...(cut && { spaceId: cut.id }) }, level, normal)
      }
    }
    solids().at(p, part => {
      if (!relevant(part, opt) || part.kind === 'water' || part.movement === false) return
      consider(part, above ? part.bottom(p) : part.top(p), above ? down : part.normal)
    })
    if (above) rocks(pointBounds(p), opt, part => consider(part, part.bottom(p), down))
    if (above && enclosures.length) {
      const b = { ...p, elevationMm: p.elevationMm + 3_000_000 }
      const shell = field.traceSegment(p, b, opt)
      if (shell && shell.t > 0) consider({ kind: 'glass', entityId: shell.entityId, floorId: glass.get(shell.entityId)?.floorId },
        interpolateSpace(p, b, shell.t).elevationMm, shell.normal)
    }
    return best
  }

  const mediumAt = (p: WorldPointMm): SpatialMediumV2 => intervals(p).some(s => inside(p.elevationMm, s)) ? 'solid' : field.mediumAt(p)
  function ray(a: WorldPointMm, b: WorldPointMm, purpose: TracePurposeV2, opt?: SpatialQueryOptionsV2): SpatialTraceHitV2 | undefined {
    if (!all && opt?.floorId && opt.floorId !== active.floor.id) return
    const options = all ? opt : { ...opt, floorId: active.floor.id }
    let hit = geology.traceSegment(a, b, options)
    const total = length(a, b)
    const take = (source: Source, contact: Contact) => {
      const { t, normal } = contact
      if (hit && hit.t <= t) return
      const p = interpolateSpace(a, b, t)
      hit = { ...surface(source, p, p.elevationMm, normal), t, distanceMm: total * t }
    }
    if (purpose !== 'spill') rocks(segmentBounds(a, b), options, part => {
      if (part.rings[0].contains(a) && a.elevationMm > part.bottom(a) && a.elevationMm < part.top(a)) {
        take(part, { t: 0, normal: up })
        return
      }
      const contact = traceSolid(part, a, b)
      if (contact) take(part, contact)
    })
    solids().along(a, b, 0, part => {
      if (purpose === 'sight' && opt?.ignoreRoofs && part.kind === 'roof') return
      if (!relevant(part, opt) || !surfaceBlocks(part, purpose)) return
      const contact = traceSolid(part, a, b)
      if (contact) take(part, contact)
    })
    if (purpose !== 'sight' && purpose !== 'light') {
      const shell = field.traceSegment(a, b, opt)
      if (shell) take({ kind: 'glass', entityId: shell.entityId, floorId: glass.get(shell.entityId)?.floorId }, shell)
    }
    if ((purpose === 'pick' || purpose === 'spill') && ocean !== undefined) {
      const t = (ocean - a.elevationMm) / (b.elevationMm - a.elevationMm)
      if (t >= 0 && t <= 1 && (!hit || t < hit.t) && mediumAt({ ...interpolateSpace(a, b, t), elevationMm: ocean - 0.01 }) === 'water') {
        take({ kind: 'ocean' }, { t, normal: up })
      }
    }
    return hit
  }

  const query: SpatialQueryV2 = {
    audience: scene.audience, boundsMm: sceneBounds(views),
    solidIntervalsAt: intervals,
    terrainIntervalsAt: geology.terrainIntervalsAt,
    terrainSurfaceAt: geology.terrainSurfaceAt,
    supportBelow: (p, opt) => vertical(p, false, opt),
    ceilingAbove: (p, opt) => vertical(p, true, opt),
    mediumAt,
    mediumIntervals(a, b) {
      if (mediumAt(a) === 'solid') return []
      const t = ray(a, b, 'sight')?.t ?? 1
      if (!t) return []
      const parts = field.mediumIntervals(a, t === 1 ? b : interpolateSpace(a, b, t))
      return t === 1 ? parts : parts.map(part => ({ ...part, tEnter: part.tEnter * t, tExit: part.tExit * t }))
    },
    traceSegment: ray,
    intersectsCapsule(feet, capsule, opt) {
      if (field.intersectsCapsule(feet, capsule, opt)) return true
      const z = feet.elevationMm
      if (intervals(feet, opt).some(s => s.topElevationMm > z + 1e-4 && s.bottomElevationMm < z + capsule.heightMm - 1e-4)) return true
      return !!query.sweepCapsule(feet, feet, capsule, opt)
    },
    sweepCapsule(a, b, capsule, opt) {
      const r = capsule.radiusMm
      const sweep = capsuleSweep(a, b, capsule)
      const bounds = padBounds(segmentBounds(a, b), r)
      let hit: SpatialTraceHitV2 | undefined
      const take = (source: Source, contact: Contact) => {
        if (hit && hit.t <= contact.t) return
        const p = interpolateSpace(a, b, contact.t)
        hit = { ...surface(source, p, p.elevationMm, contact.normal), t: contact.t, distanceMm: contact.t * length(a, b) }
      }
      rocks(bounds, opt, part => {
        if (part.bottom(a) >= Math.max(a.elevationMm, b.elevationMm) + capsule.heightMm ||
          part.top(a) <= Math.min(a.elevationMm, b.elevationMm)) return
        if (part.rings[0].contains(a) && a.elevationMm < part.top(a) && a.elevationMm + capsule.heightMm > part.bottom(a)) {
          take(part, { t: 0, normal: up })
          return
        }
        for (const facet of facetsOf(part)) {
          const contact = sweep(facet, hit?.t)
          if (contact) take(part, contact)
        }
      })
      for (const id of hostIds) {
        if (!relevantHost(id, opt)) continue
        for (const facet of geology.facetsIn(id, bounds)) {
          if (opt?.excludeEntityId && opt.excludeEntityId === facet.entityId) continue
          const contact = sweep(facet)
          if (contact) take({ ...facet, floorId: id }, contact)
        }
      }
      solids().along(a, b, r, part => {
        if (!relevant(part, opt) || !surfaceBlocks(part, 'movement')) return
        for (const facet of facetsOf(part)) {
          const contact = sweep(facet)
          if (contact) take(part, contact)
        }
      })
      const shell = field.sweepCapsule(a, b, capsule, opt)
      if (shell) take({ kind: 'glass', entityId: shell.entityId, floorId: glass.get(shell.entityId)?.floorId }, shell)
      return hit
    },
    isSheltered: field.isSheltered,
    exposureAt(p) {
      const sealed = field.contains(p)
      if (sealed || (ocean !== undefined && p.elevationMm < ocean)) return { sealed, precipitation: 0, wind: 0, outdoorFog: 0 }
      const covered = intervals(p).some(s => s.topElevationMm > p.elevationMm && s.top !== 'prop')
      return { sealed, precipitation: covered ? 0 : 1, wind: 1, outdoorFog: 1 }
    },
  }
  indexes.query = query
  queries.set(key, indexes)
  cache.set(scene, queries)
  return query
}
