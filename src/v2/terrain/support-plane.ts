import {
  distancePointToSegmentMm, hasAbsolutePropElevation, isLayerHidden, pointInPolygonMm, propModuleKind, propRotationAxes, sameJsonValue,
  type AudienceSceneV2, type Id, type LightV2, type PathV2, type PointMm, type PropV2, type RoomV2,
  type ResolvedPropV2, type SpatialSurfaceHitV2, type SpatialSurfaceKindV2, type WallV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { compileGeology } from './geology.js'
import { fluidRing } from './fluid-geometry.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import { compileEditingSupportQuery, prepareSpatialScene } from './spatial-query.js'
import { finishTerrain } from './steps.js'
import { pendingGround } from './terrain-projection.js'
import { waterSupportAt } from './water-support.js'

export type SupportEntity = PropV2 | LightV2 | RoomV2 | WallV2 | PathV2
type SupportEntityKind = 'prop' | 'light' | 'room' | 'wall' | 'path'
export interface SupportPlaneOptions {
  floorId?: Id
  spaceId?: Id
  excludeEntityId?: Id
  maxRiseMm?: number
  maxDropMm?: number
}
export interface SupportEvaluation {
  supported: boolean
  plane?: SpatialSurfaceHitV2
}
export interface SupportDiagnostic {
  id: Id
  kind: SupportEntityKind
  floorId: Id
  positionMm: PointMm
  elevationMm: number
}

const groundKinds = new Set<SpatialSurfaceKindV2>(['ground', 'rock', 'excavation-floor', 'floating-rock'])
const decks = new Set<SpatialSurfaceKindV2>(['floor', 'roof', 'bridge', 'stairs', 'ramp'])
const up = { x: 0, y: 0, z: 1 }
const contactMm = 2
const legacyPropContactMm = 30
const fixtureClearanceMm = 30
const foundationMm = 350
const maxBridgePierMm = 700
const placementDropMm = 3_500
const implicitTableRiseMm = 1_500
const supportOrder: Partial<Record<SpatialSurfaceKindV2, number>> = {
  prop: 3, bridge: 2, stairs: 2, ramp: 2, floor: 1, roof: 1,
}

function isFixture(item: PropV2 | LightV2) {
  return !('sizeMm' in item) || item.category === 'lantern' || item.volumeKind === 'lamp' || propModuleKind(item) === 'lamp'
}

export function supportEntityKind(entity: SupportEntity): SupportEntityKind {
  if ('sizeMm' in entity) return 'prop'
  if ('positionMm' in entity) return 'light'
  if ('polygonMm' in entity) return 'room'
  return 'startMm' in entity ? 'wall' : 'path'
}

export function* supportEntities(view: WorldViewV2): Generator<SupportEntity> {
  yield* view.props
  yield* view.lights
  yield* view.rooms
  for (const wall of view.walls) if (!wall.roomIds.length) yield wall
  yield* view.paths
}

function planeOrder(a: SpatialSurfaceHitV2, b: SpatialSurfaceHitV2) {
  return b.pointMm.elevationMm - a.pointMm.elevationMm || (supportOrder[b.kind] ?? 0) - (supportOrder[a.kind] ?? 0)
}

function segmentSamples(a: PointMm, b: PointMm): PointMm[] {
  const count = Math.min(64, Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 500)))
  return Array.from({ length: count + 1 }, (_, i) => ({
    x: Math.round(a.x + (b.x - a.x) * i / count), y: Math.round(a.y + (b.y - a.y) * i / count),
  }))
}

function footprintSamples(ring: PointMm[]): PointMm[] {
  const minX = Math.min(...ring.map(p => p.x)), minY = Math.min(...ring.map(p => p.y))
  const maxX = Math.max(...ring.map(p => p.x)), maxY = Math.max(...ring.map(p => p.y))
  const samples = ring.flatMap((p, i) => segmentSamples(p, ring[(i + 1) % ring.length]).slice(0, -1))
  const dx = Math.max(500, (maxX - minX) / 32), dy = Math.max(500, (maxY - minY) / 32)
  for (let y = minY + dy / 2; y < maxY; y += dy) {
    for (let x = minX + dx / 2; x < maxX; x += dx) {
      const p = { x: Math.round(x), y: Math.round(y) }
      if (pointInPolygonMm(p, ring)) samples.push(p)
    }
  }
  return samples
}

function pathSamples(path: PathV2, bridge?: ReturnType<typeof effectiveBridgeDeck>): WorldPointMm[] {
  const line = path.centerlineMm
  const from = path.fromElevationMm ?? path.elevationMm
  const to = path.toElevationMm ?? (path.kind === 'stairs' || path.kind === 'ramp' ? from + 1200 : path.elevationMm)
  if (bridge) return [bridge.pointAt(0), bridge.pointAt(bridge.lengthMm)]
  if (path.kind !== 'road') return [{ ...line[0], elevationMm: from }, { ...line.at(-1)!, elevationMm: to }]
  const ends = line.slice(1)
  const lengths = ends.map((p, i) => Math.hypot(p.x - line[i].x, p.y - line[i].y))
  const length = lengths.reduce((a, b) => a + b, 0) || 1
  let travelled = 0
  return ends.flatMap((p, i) => {
    const run = segmentSamples(line[i], p)
    const points = run.map((point, j) => ({
      ...point, elevationMm: from + (to - from) * (travelled + lengths[i] * j / (run.length - 1)) / length,
    }))
    travelled += lengths[i]
    return points
  })
}

const byScene = new WeakMap<AudienceSceneV2, ReturnType<typeof buildSupportIndex>>()

export function supportIndex(scene: AudienceSceneV2) {
  let index = byScene.get(scene)
  if (!index) {
    index = buildSupportIndex(scene)
    byScene.set(scene, index)
  }
  return index
}

export function stagedSupportIndex(scene: AudienceSceneV2, placed: ReadonlyMap<Id, PropV2 | LightV2>) {
  return buildSupportIndex(scene, placed)
}

function buildSupportIndex(input: AudienceSceneV2, placed?: ReadonlyMap<Id, PropV2 | LightV2>) {
  const scene = prepareSpatialScene(input)
  const views = new Map(scene.floors.map(view => [view.floor.id, view]))
  // A scene without foundation offsets already contains the authored poses.
  // Only a genuinely reprojected scene needs a second lookup for draft checks.
  const raw = scene === input ? undefined : new Map<Id, SupportEntity>()
  if (raw) for (const view of input.floors) for (const entity of supportEntities(view)) raw.set(entity.id, entity)
  const entities = new Map<Id, SupportEntity>()
  for (const view of scene.floors) {
    for (const entity of supportEntities(view)) entities.set(entity.id, entity)
    for (const wall of view.walls) entities.set(wall.id, wall)
  }
  const cuts = new Map(scene.excavations.map(cut => [cut.id, cut]))
  const geology = compileGeology(scene)
  const query = compileEditingSupportQuery(scene)
  const wallTop = new Map<Id, number>()
  const rooms = scene.floors.flatMap(view => {
    const wallHeights = new Map<Id, number>()
    for (const wall of view.walls) if (!isLayerHidden(view.layers, wall.layerId)) {
      for (const id of wall.roomIds) wallHeights.set(id, Math.max(wallHeights.get(id) ?? -Infinity, wall.elevationMm + wall.heightMm))
    }
    const buildings = new Map(view.buildings.map(building => [building.id, building]))
    const local = view.rooms.filter(room => !isLayerHidden(view.layers, room.layerId)).map(room => {
      const original = wallHeights.get(room.id) ?? -Infinity
      const profile = buildings.get(room.buildingId ?? '')?.profile
      const count = room.storeySection?.storeys ?? room.frontage?.storeys ?? profile?.storeys ?? 1
      const height = room.storeySection?.heightMm ?? profile?.storeyHeightMm ?? original - room.elevationMm
      const top = original === -Infinity ? original : Math.max(original, room.elevationMm + count * height)
      wallTop.set(room.id, top)
      return { room, top, ring: fluidRing(room.polygonMm) }
    })
    return local
  })
  const ground = (view: WorldViewV2, p: WorldPointMm, spaceId?: Id, hint?: number) =>
    view.floor.terrainDomain === 'none' && !view.floor.surfaceHostFloorId && !cuts.has(spaceId ?? '') ? undefined
      : geology.groundAt(view.floor.id, p, spaceId, hint)

  function projected<T extends SupportEntity>(item: T): T {
    if (!raw) return item
    const original = raw.get(item.id)
    const projectedItem = entities.get(item.id)
    return projectedItem && original && sameJsonValue(item, original) ? projectedItem as T : item
  }

  function masked(p: PointMm, low: number, high = low) {
    return scene.audience === 'player' && query.solidIntervalsAt(p).some(span =>
      span.top === 'privacy-mask' && span.bottomElevationMm <= high && span.topElevationMm >= low)
  }

  function planeAt(p: WorldPointMm, opts: SupportPlaneOptions, accept: (s: SpatialSurfaceHitV2) => boolean) {
    const upper = p.elevationMm + (opts.maxRiseMm ?? 0) + 1e-5
    const lower = p.elevationMm - (opts.maxDropMm ?? Infinity) - 1e-5
    const spans = query.solidIntervalsAt(p)
    // A player query cannot inspect anything behind an opaque privacy volume.
    const masks = spans.filter(s => s.top === 'privacy-mask' && s.bottomElevationMm <= upper)
    const results: SpatialSurfaceHitV2[] = []
    for (const span of spans) {
      const { entityId, floorId, top: kind } = span
      let height = span.topElevationMm
      if (kind === 'prop' && entityId) {
        const replacement = placed?.get(entityId)
        const original = entities.get(entityId)
        if (replacement && original && 'positionMm' in original) height += baseAt(replacement) - baseAt(original)
      }
      if (opts.excludeEntityId && entityId === opts.excludeEntityId || height < lower || height > upper ||
          (!groundKinds.has(kind) && !decks.has(kind) && kind !== 'prop')) continue
      const cut = entityId && cuts.get(entityId)
      const owner = entityId && entities.get(entityId)
      const spaceId = (cut && cut.id) || (owner && owner.spaceId) || span.topCliffId
      // A specific excavation may see continuous rock but must not borrow a
      // different excavation's floor through an intervening solid ceiling.
      if (opts.spaceId && spaceId && opts.spaceId !== spaceId && groundKinds.has(kind)) continue
      const floor = opts.floorId && views.get(opts.floorId)?.floor
      if (opts.floorId && floorId !== opts.floorId && floorId !== (floor && floor.surfaceHostFloorId) &&
          !(cut && cut.floorId === opts.floorId) && (views.get(floorId ?? '')?.floor.elevationMm ?? Infinity) > upper) continue
      if (masks.some(mask => mask.topElevationMm >= height)) continue
      const normal = span.topNormal ?? up
      if (normal.z <= 0.05) continue
      const hit = { kind, floorId, entityId, spaceId, pointMm: { x: p.x, y: p.y, elevationMm: Math.round(height) }, normal }
      results.push(hit)
    }
    return results.sort(planeOrder).find(accept)
  }

  function baseAt(item: PropV2 | LightV2) {
    const view = views.get(item.floorId)
    if (!view || !('sizeMm' in item) || hasAbsolutePropElevation(item) || item.roomId || (item as ResolvedPropV2).mount ||
        (item.spaceId && cuts.has(item.spaceId)) || item.pinnedMount) return item.elevationMm
    const at = { ...item.positionMm, elevationMm: item.elevationMm }
    const groundMm = ground(view, at, item.spaceId, item.supportElevationMm)
    return Math.round((groundMm ?? view.floor.elevationMm) + item.elevationMm - view.floor.elevationMm)
  }

  function wallContact(item: PropV2 | LightV2): SpatialSurfaceHitV2 | undefined {
    const view = views.get(item.floorId)
    const mount = 'sizeMm' in item ? (item as ResolvedPropV2).mount : undefined
    if (!view || ('sizeMm' in item && !mount && !item.pinnedMount && !item.autoMount && !item.modelAssetId && !isFixture(item))) return
    if (masked(item.positionMm, item.elevationMm)) return
    if (mount) {
      const host = entities.get(mount.hostId)
      if (host && 'centerlineMm' in host && !isLayerHidden(view.layers, host.layerId) &&
          distancePointToSegmentMm(item.positionMm, host.centerlineMm[0], host.centerlineMm.at(-1)!).distMm <= host.widthMm) {
        return { kind: host.kind === 'road' ? 'floor' : host.kind, pointMm: { ...item.positionMm, elevationMm: item.elevationMm },
          floorId: view.floor.id, entityId: host.id, normal: up }
      }
    }
    // The rotated support radius cannot exceed half the footprint diagonal.
    // Reject distant walls before projecting, sampling terrain or testing openings.
    const prop = 'sizeMm' in item ? item : undefined
    const clearance = prop?.pinnedMount ? 500 : mount || isFixture(item) ? fixtureClearanceMm : 0
    const radius = prop ? Math.ceil(Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * (prop.scale ?? 1) / 2) + clearance : 110
    const { x, y } = item.positionMm
    const { cos, sin } = propRotationAxes(prop?.rotationDeg ?? 0)
    for (const wall of view.walls) {
      const { startMm: a, endMm: b } = wall
      const pad = wall.thicknessMm / 2 + radius
      if (x < Math.min(a.x, b.x) - pad || x > Math.max(a.x, b.x) + pad ||
          y < Math.min(a.y, b.y) - pad || y > Math.max(a.y, b.y) + pad) continue
      if (isLayerHidden(view.layers, wall.layerId) || (item.spaceId && wall.spaceId && item.spaceId !== wall.spaceId)) continue
      if (mount && mount.hostId !== wall.id && !wall.openings.some(opening => opening.id === mount.hostId)) continue
      const distance = distancePointToSegmentMm(item.positionMm, a, b)
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
      const normal = { x: (b.y - a.y) / length, y: (a.x - b.x) / length, z: 0 }
      let extent = 110
      if (prop) {
        extent = (Math.abs(normal.x * cos + normal.y * sin) * prop.sizeMm.width +
          Math.abs(normal.x * sin - normal.y * cos) * prop.sizeMm.depth) * (prop.scale ?? 1) / 2 + clearance
      }
      if (distance.distMm > wall.thicknessMm / 2 + extent) continue
      const base = baseAt(item)
      const top = base + ('sizeMm' in item ? item.sizeMm.height * (item.scale ?? 1) : 0)
      const head = Math.max(wall.elevationMm + wall.heightMm, ...wall.roomIds.map(id => wallTop.get(id) ?? -Infinity))
      if (top < wall.elevationMm || base > head + legacyPropContactMm) continue
      const opening = wall.openings.find(opening => (!opening.secret || opening.revealed)
        && Math.abs(distance.offsetMm - opening.centerOffsetMm) < opening.widthMm / 2
        && item.elevationMm >= wall.elevationMm + opening.sillMm
        && item.elevationMm <= wall.elevationMm + opening.sillMm + opening.heightMm)
      if (opening && mount?.hostId !== opening.id) continue
      if (masked(distance.projectedMm, item.elevationMm)) continue
      return { kind: 'wall', floorId: view.floor.id, entityId: opening?.id ?? wall.id,
        pointMm: { ...item.positionMm, elevationMm: base }, normal }
    }
  }

  // A fixture may touch the structure directly or reach it via a bracket or
  // suspension. Validate the endpoint in the audience's actual solid column.
  // The support pose is the lamp base, so losing a hook drops from the lamp.
  function fixtureContact(item: PropV2 | LightV2, visiting: Set<Id>): SpatialSurfaceHitV2 | undefined {
    if (!isFixture(item) || visiting.has(item.id)) return
    const base = baseAt(item)
    const pointMm = { ...item.positionMm, elevationMm: base }
    const size = 'sizeMm' in item ? item.sizeMm : undefined
    const scale = 'sizeMm' in item ? item.scale ?? 1 : 1
    const height = Math.round((size?.height ?? 0) * scale)
    if (masked(pointMm, base, base + height)) return
    const offset = item.fixtureOffsetMm
    const options = { excludeEntityId: item.id, floorId: item.floorId, spaceId: item.spaceId }
    const probes: WorldPointMm[] = []
    if (offset) {
      probes.push({ x: pointMm.x + offset.x, y: pointMm.y + offset.y, elevationMm: base + offset.elevationMm })
    } else {
      probes.push({ ...pointMm, elevationMm: base + height })
      const { cos, sin } = propRotationAxes('sizeMm' in item ? item.rotationDeg : 0)
      for (const dir of [-1, 1]) {
        const u = dir * ((size?.width ?? 160) * scale / 2 + fixtureClearanceMm)
        const v = dir * ((size?.depth ?? 160) * scale / 2 + fixtureClearanceMm)
        const elevationMm = base + Math.round(height / 2)
        probes.push({ x: pointMm.x + Math.round(u * cos), y: pointMm.y + Math.round(u * sin), elevationMm },
          { x: pointMm.x - Math.round(v * sin), y: pointMm.y + Math.round(v * cos), elevationMm })
      }
    }
    for (const probe of probes) {
      const z = probe.elevationMm
      const spans = query.solidIntervalsAt(probe, options)
      if (spans.some(s => s.top === 'privacy-mask' && s.bottomElevationMm <= z && s.topElevationMm >= z)) continue
      for (const span of spans) {
        const { floorId, entityId, top: kind } = span
        if ((span.bottom === 'excavation-ceiling' || decks.has(span.bottom)) &&
            (!item.spaceId || !span.bottomEntityId || span.bottomEntityId === item.spaceId) &&
            Math.abs(span.bottomElevationMm - z) <= fixtureClearanceMm) {
          return { kind: span.bottom, entityId: span.bottomEntityId ?? entityId, floorId, pointMm, normal: { x: 0, y: 0, z: -1 } }
        }
        const normal = { x: 0, y: 0, z: 0 }
        if (kind === 'prop' && entityId) {
          const original = entities.get(entityId)
          const host = placed?.get(entityId) ?? original
          if (!host || !('sizeMm' in host) || !original || !('sizeMm' in original) || host.airborne ||
              visiting.has(entityId)) continue
          // Hollow decorative meshes use a bounds proxy. Only a declared hook
          // can locate an emitter inside it. Lamps cannot prop each other up.
          const structure = host.category === 'column-base' || host.modelAssetId && (!host.isDecoration || offset)
          if (isFixture(host) ? !!size : !structure) continue
          const movedBy = baseAt(host) - baseAt(original)
          if (span.bottomElevationMm + movedBy > z || span.topElevationMm + movedBy < z) continue
          visiting.add(item.id)
          const supported = status(host, visiting).supported
          visiting.delete(item.id)
          if (supported) return { kind, entityId, floorId, pointMm, normal }
        }
        if (span.bottomElevationMm > z || span.topElevationMm < z) continue
        if (offset && kind === 'wall' && entityId && entities.has(entityId)) return { kind, entityId, floorId, pointMm, normal }
        if (groundKinds.has(kind) && (probe.x !== pointMm.x || probe.y !== pointMm.y)) {
          const side = geology.traceSegment({ ...pointMm, elevationMm: z }, probe, options)
          if (side && Math.abs(side.normal.z) < 0.7) return { kind: side.kind, entityId: side.entityId, floorId, pointMm, normal }
        }
      }
    }
  }

  function attached(item: PropV2 | LightV2, visiting: Set<Id>) {
    return item.fixtureOffsetMm ? fixtureContact(item, visiting) : wallContact(item) ?? fixtureContact(item, visiting)
  }

  function solidModelContact(item: PropV2, visiting: Set<Id>): SpatialSurfaceHitV2 | undefined {
    if (!item.modelAssetId || item.volumeKind === 'flat' || visiting.has(item.id)) return
    const z = baseAt(item)
    const scale = item.scale ?? 1
    const top = z + item.sizeMm.height * scale
    const { cos, sin } = propRotationAxes(item.rotationDeg)
    const near = item.isDecoration ? 250 : legacyPropContactMm
    const at = (u: number, v: number) => {
      const x = u * item.sizeMm.width * scale / 2, y = v * item.sizeMm.depth * scale / 2
      return { x: Math.round(item.positionMm.x + cos * x - sin * y), y: Math.round(item.positionMm.y + sin * x + cos * y) }
    }
    const offsets = item.isDecoration ? [-1, -.5, 0, .5, 1] : [-1, 0, 1]
    const descending = (lower: number, upper: number) => ({ floorId: item.floorId, spaceId: item.spaceId,
      excludeEntityId: item.id, maxRiseMm: upper - z, maxDropMm: z - lower })
    visiting.add(item.id)
    try {
      for (const u of offsets) for (const v of offsets) {
        const p = at(u, v)
        const spans = query.solidIntervalsAt(p)
        if (spans.some(span => span.top === 'privacy-mask' && span.bottomElevationMm <= top && span.topElevationMm >= z)) continue
        const contact = planeAt({ ...p, elevationMm: z }, descending(z - near, z + near), hit => supportsProp(hit, visiting))
        if (contact) return contact
        for (const span of spans) {
          if (!span.entityId || visiting.has(span.entityId) || span.topElevationMm < z - near || span.bottomElevationMm > top + near) continue
          if (span.top === 'wall' || groundKinds.has(span.top) && (item.isDecoration || span.topElevationMm <= z + 600) ||
              item.isDecoration && decks.has(span.top) && span.bottomElevationMm >= top - near) {
            // Large meshes can meet the cliff beside them or be hung from
            // the underside of a slab. There must be physical volume contact.
            return { kind: span.top, entityId: span.entityId, floorId: span.floorId,
              normal: { x: 0, y: 0, z: 0 }, pointMm: { ...p, elevationMm: z } }
          }
        }
      }
    } finally {
      visiting.delete(item.id)
    }
  }

  function evaluatePoints(item: RoomV2 | WallV2 | PathV2, accept: (hit: SpatialSurfaceHitV2) => boolean): SupportEvaluation {
    if ('polygonMm' in item && item.storeySection?.storeyNumber !== undefined && item.storeySection.storeyNumber > 1) {
      // Contiguous generated upper storeys have structural bearing in the
      // lower storey's enclosing walls instead of a separate roof slab.
      const lower = [...entities.values()].find(entity => 'polygonMm' in entity && entity.buildingId === item.buildingId &&
        entity.storeySection?.storeyNumber === item.storeySection!.storeyNumber - 1 &&
        entity.elevationMm + entity.storeySection.heightMm === item.elevationMm)
      if (scene.audience === 'gm' && lower && 'polygonMm' in lower && sameJsonValue(lower.polygonMm, item.polygonMm) &&
          !isLayerHidden(views.get(lower.floorId)?.layers, lower.layerId)) return { supported: true }
    }
    const elevationMm = item.elevationMm
    const view = views.get(item.floorId)
    const bridge = view && 'centerlineMm' in item && item.kind === 'bridge'
      ? effectiveBridgeDeck(view, item, p => geology.groundAt(item.floorId, p, item.spaceId, item.supportElevationMm)) : undefined
    let approach: ReturnType<typeof terrainPathSpans> | undefined
    const samples = 'centerlineMm' in item ? pathSamples(item, bridge) : ('polygonMm' in item
      ? footprintSamples(item.polygonMm) : segmentSamples(item.startMm, item.endMm)).map(p => ({ ...p, elevationMm }))
    const maxDropMm = 'centerlineMm' in item && item.kind !== 'road' ? maxBridgePierMm : foundationMm
    const followsTerrain = !('centerlineMm' in item) || item.kind === 'road'
    const incline = 'centerlineMm' in item && (item.kind === 'stairs' || item.kind === 'ramp')
    const groundFloorId = view?.floor.surfaceHostFloorId ?? item.floorId
    const framing = 'polygonMm' in item ? rooms.filter(entry => entry.room.id !== item.id && entry.room.elevationMm < elevationMm &&
      entry.top >= elevationMm - 100 && entry.top <= elevationMm + foundationMm) : []
    const preferred = (p: WorldPointMm) => planeAt(p, { floorId: item.floorId, spaceId: item.spaceId, excludeEntityId: item.id,
      maxDropMm, maxRiseMm: foundationMm }, hit => {
      if (!accept(hit)) return false
      if (hit.kind !== 'prop') return true
      const host = indexProp(hit)
      // Authored solid construction modules can bear the underside of a
      // deck. Ordinary furnishings are unsuitable for structural work.
      return !!host && 'sizeMm' in host && !!host.modelAssetId && !!host.isDecoration && !host.airborne &&
        status(host, new Set([item.id])).supported
    })
    const localHost = (p: WorldPointMm, rise: number, drop: number) => planeAt(p, {
      floorId: item.floorId, spaceId: item.spaceId, excludeEntityId: item.id, maxRiseMm: rise, maxDropMm: drop,
    }, hit => hit.floorId === groundFloorId && groundKinds.has(hit.kind) && accept(hit))
    let missing = 0
    let plane: SpatialSurfaceHitV2 | undefined
    for (const [i, p] of samples.entries()) {
      let contact = preferred(p)
      if (!contact && followsTerrain && (item.elevationMm === view?.floor.elevationMm ||
          'polygonMm' in item && view?.floor.terrainDomain !== 'none' || view?.floor.surfaceHostFloorId)) {
        // A sloped foundation reaches the local geological host below its foot.
        // It cannot borrow an unrelated lower terrain layer across an open gap.
        const road = 'centerlineMm' in item && item.kind === 'road'
        contact = localHost(p, road ? 30_000 : 1_500, road ? 30_000 : 5_000)
      }
      if (!contact && 'centerlineMm' in item && item.kind !== 'road') {
        approach ??= terrainPathSpans(item, bridge)
        const span = i === 0 ? approach[0] : approach.at(-1)
        const end = i === 0 ? span?.start : span?.end
        // The deck bears across its width and through its short approach.
        if (end) {
          const next = i === 0 ? span?.end.center : span?.start.center
          const length = next ? Math.hypot(next.x - p.x, next.y - p.y) : 0
          const run = length && next ? { x: (next.x - p.x) / length, y: (next.y - p.y) / length } : { x: 0, y: 0 }
          for (const at of [p, end.left, end.right]) {
            const approachMm = Math.min(650, item.widthMm / 2)
            for (const offset of [0, -approachMm, approachMm]) {
              const probe = { x: at.x + run.x * offset, y: at.y + run.y * offset, elevationMm: p.elevationMm }
              contact = preferred(probe) ?? (item.kind === 'bridge' ? localHost(probe, 1_500, 10_000) : undefined)
              if (contact) break
            }
            if (contact) break
          }
        }
      }
      if (!contact) {
        const frame = !masked(p, p.elevationMm) && framing.find(entry => entry.ring.contains(p))
        if (frame) contact = { kind: 'floor', entityId: frame.room.id, floorId: frame.room.floorId, pointMm: p, normal: up }
      }
      if (contact) plane = contact
      else if (incline) missing++
      else if (!('polygonMm' in item)) return { supported: false }
      else missing++
    }
    const supported = incline ? !!plane : !!plane && missing <= Math.floor(samples.length * 0.12)
    return { supported, plane: supported ? plane : undefined }
  }

  function status(item: SupportEntity, visiting = new Set<Id>()): SupportEvaluation {
    const view = views.get(item.floorId)
    if (!view || isLayerHidden(view.layers, item.layerId)) return { supported: false }
    if (!('positionMm' in item)) return evaluatePoints(item, () => true)
    if (item.airborne) return { supported: true }
    const tolerance = item.supportElevationMm !== undefined ? contactMm : legacyPropContactMm
    const mounted = 'sizeMm' in item && item.waterDraftMm !== undefined
      ? waterSupportAt(scene, query, item, tolerance, tolerance) : attached(item, visiting)
    if (mounted) return { supported: true, plane: mounted }
    const base = 'sizeMm' in item ? baseAt(item) : item.supportElevationMm ?? item.elevationMm
    const plane = findLanding({ ...item.positionMm, elevationMm: base }, item, tolerance,
      'sizeMm' in item || item.supportElevationMm !== undefined || item.fixtureOffsetMm ? tolerance : placementDropMm, visiting)
      ?? ('sizeMm' in item ? solidModelContact(item, visiting) : undefined)
    return { supported: !!plane, plane }
  }

  function findLanding(p: WorldPointMm, item: PropV2 | LightV2, maxRiseMm: number, maxDropMm = Infinity, visiting = new Set<Id>()) {
    if (visiting.has(item.id)) return
    visiting.add(item.id)
    const plane = planeAt(p, { floorId: item.floorId, spaceId: item.spaceId, excludeEntityId: item.id, maxRiseMm, maxDropMm },
      hit => supportsProp(hit, visiting))
    visiting.delete(item.id)
    return plane
  }

  function supportsProp(hit: SpatialSurfaceHitV2, visiting: Set<Id>) {
    if (hit.entityId && visiting.has(hit.entityId)) return false
    if (hit.kind !== 'prop') return true
    const host = indexProp(hit)
    return !!host && !visiting.has(host.id) && status(host, visiting).supported
  }

  function placement(item: PropV2 | LightV2, forceDrop = false, pickedGround = false) {
    const view = views.get(item.floorId)
    if (!view) return
    const pose = projected(item)
    const floating = 'sizeMm' in pose && pose.waterDraftMm !== undefined
    const current = forceDrop || floating ? undefined : attached(pose, new Set()) ?? ('sizeMm' in pose ? solidModelContact(pose, new Set()) : undefined)
    if (current) return current
    const base = baseAt(pose)
    const p = { ...pose.positionMm, elevationMm: base }
    if (floating) {
      const rise = forceDrop ? contactMm : foundationMm
      const drop = forceDrop ? Infinity : placementDropMm
      const water = waterSupportAt(scene, query, pose, rise, drop)
      const solid = findLanding(p, pose, rise, drop)
      return water && (!solid || water.pointMm.elevationMm > solid.pointMm.elevationMm) ? water : solid
    }
    // A raycast on the ground has already disambiguated the surface. Do not
    // rest a second stamp on top of an object overlapping the pointer in plan.
    if (pickedGround && !forceDrop) return planeAt(p, { floorId: pose.floorId, spaceId: pose.spaceId,
      excludeEntityId: pose.id, maxRiseMm: foundationMm, maxDropMm: placementDropMm }, hit => hit.kind !== 'prop')
    if (!forceDrop && pose.supportElevationMm !== undefined && (pose.supportElevationMm !== pose.elevationMm || 'sizeMm' in pose)) {
      p.elevationMm = pose.supportElevationMm
      return findLanding(p, pose, contactMm, placementDropMm)
    }
    if (!forceDrop && 'sizeMm' in pose) {
      const visiting = new Set<Id>([pose.id])
      const table = planeAt(p, { floorId: pose.floorId, spaceId: pose.spaceId, excludeEntityId: pose.id,
        maxRiseMm: implicitTableRiseMm, maxDropMm: contactMm }, hit => hit.kind === 'prop' && supportsProp(hit, visiting))
      if (table) return table
    }
    return findLanding(p, pose, forceDrop ? contactMm : foundationMm, forceDrop ? Infinity : placementDropMm)
  }

  const indexProp = (hit: SpatialSurfaceHitV2) => hit.kind === 'prop'
    ? placed?.get(hit.entityId ?? '') ?? entities.get(hit.entityId ?? '') : undefined

  return {
    scene, entities, projected, baseAt, status, placement, planeAt,
    prepareSolids: query.prepareSolids,
    waterline: (item: PropV2) => waterSupportAt(scene, query, item, Infinity, Infinity),
  }
}

/** The query starts from an audience-filtered scene, with the same height and geometry as the editor. */
export function resolveSupportPlane(scene: AudienceSceneV2, point: WorldPointMm, options: SupportPlaneOptions = {}) {
  const index = supportIndex(scene)
  return index.planeAt(point, options, hit => {
    if (hit.kind !== 'prop') return true
    const host = index.entities.get(hit.entityId ?? '')
    return !!host && index.status(host).supported
  })
}

export function evaluateEntitySupport(scene: AudienceSceneV2, entity: SupportEntity): SupportEvaluation {
  const index = supportIndex(scene)
  return index.status(index.projected(entity))
}

export function resolveSupportPlacement(scene: AudienceSceneV2, entity: PropV2 | LightV2, pickedGround = false) {
  return supportIndex(scene).placement(entity, false, pickedGround)
}

const diagnosis = new WeakMap<AudienceSceneV2, {
  issues: SupportDiagnostic[]
  contacts?: WeakMap<PropV2 | LightV2, SupportEvaluation>
}>()

/** Only top-level contacts for a complete, immutable previous projection.
 * A staged edit can move other supports and must always run a fresh query. */
export function inspectedSupport(scene: AudienceSceneV2, item: PropV2 | LightV2) {
  return diagnosis.get(scene)?.contacts?.get(item) ?? supportIndex(scene).status(item)
}

export function collectSupportDiagnostics(scene: AudienceSceneV2): SupportDiagnostic[] {
  return finishTerrain(supportDiagnosticSteps(scene))
}

/** An interrupted inspection must never publish a partial issue list. */
export function* supportDiagnosticSteps(scene: AudienceSceneV2, retainContacts = false): Generator<void, SupportDiagnostic[]> {
  const cached = diagnosis.get(scene)
  if (cached) return cached.issues
  const pending = pendingGround.get(scene)
  if (pending) yield* pending()
  const index = supportIndex(scene)
  const result: SupportDiagnostic[] = []
  const contacts = retainContacts ? new WeakMap<PropV2 | LightV2, SupportEvaluation>() : undefined
  let prepared = false
  for (const view of index.scene.floors) {
    for (const item of supportEntities(view)) {
      yield
      if (isLayerHidden(view.layers, item.layerId) || 'airborne' in item && item.airborne) continue
      if (!prepared) {
        yield* index.prepareSolids()
        prepared = true
      }
      const status = index.status(item)
      if ('positionMm' in item) contacts?.set(item, status)
      if (status.supported) continue
      const positionMm = 'positionMm' in item ? item.positionMm : 'polygonMm' in item ? item.polygonMm[0]
        : 'startMm' in item ? item.startMm : item.centerlineMm[0]
      result.push({ id: item.id, kind: supportEntityKind(item), floorId: item.floorId, positionMm: { ...positionMm },
        elevationMm: 'positionMm' in item ? index.baseAt(item) : item.elevationMm })
    }
  }
  diagnosis.set(scene, { issues: result, contacts })
  return result
}
