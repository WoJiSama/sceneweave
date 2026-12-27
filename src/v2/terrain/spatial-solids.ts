import earcut from 'earcut'
import {
  effectiveOpeningBlocksMovement, effectiveOpeningBlocksSight, getFluidSurfaceElevationMm, hasAbsolutePropElevation, isLayerHidden,
  propJointFootprintsMm, propRotationAxes, wallLengthMm,
  type BoundsMm, type Id, type MaterialCategory, type PathSectionMm, type PathV2, type PointMm, type ResolvedMaskVolumeV2, type SpatialNormalV2, type SpatialSurfaceKindV2,
  type TracePurposeV2, type WallV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { difference, dot, fluidRing, mix, mixPoint, padBounds, pointBounds, ringBounds, segmentBounds, spatialIndex, type FluidRing } from './fluid-geometry.js'
import { geologyForView, type GeologyV2 } from './geology.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import type { Contact, TriangleMm } from './spatial-sweep.js'
import { finishTerrain } from './steps.js'

interface SolidSource {
  floorId: Id
  entityId: Id
  spaceId?: Id
  kind: SpatialSurfaceKindV2
  sight?: boolean
  movement?: boolean
}
type Level = (p: PointMm) => number
interface Solid extends SolidSource {
  rings: FluidRing[]
  bottom: Level
  top: Level
  normal: SpatialNormalV2
  bottomNormal?: SpatialNormalV2
  facets?: TriangleMm[]
}

const up = { x: 0, y: 0, z: 1 }
export const PATH_SLAB_MM = 100
const MAX_FOOTING_DROP_MM = 600
const contactToleranceMm = 1e-5
const masonry = new Set<MaterialCategory>(['stone-floor', 'basalt-floor', 'ground-rock', 'ground-gravel', 'path-cobble'])

type Corners<T> = readonly [T, T, T, T]
type DeckSpan = ReturnType<typeof terrainPathSpans>[number]
type InclinedSpan = Omit<DeckSpan, 'bounds'> & { footings?: readonly [Corners<number> | undefined, Corners<number> | undefined] }

function rockContact(geology: GeologyV2, p: PointMm, treadMm: number) {
  const underside = treadMm - PATH_SLAB_MM
  const lowest = underside - MAX_FOOTING_DROP_MM
  const ray = (from: number, to: number) => geology.traceSegment({ ...p, elevationMm: from }, { ...p, elevationMm: to })
  // With no floor restriction the ray can land on any visible host, including
  // the shoulder of an overhang on a lower floor. A cavity face is kept clear.
  const hit = ray(treadMm + contactToleranceMm, lowest - contactToleranceMm)
  if (hit) {
    if (!hit.floorId || hit.spaceId || hit.normal.z <= 0 || hit.kind === 'excavation-floor') return
    const level = hit.pointMm.elevationMm
    return { host: hit.floorId, bottom: Math.max(lowest, Math.min(underside, Math.floor(level + contactToleranceMm))) }
  }
  // An edge already embedded in rock is bearing. An outward-facing hit
  // above it only counts if the excavated interval actually contains it.
  const above = ray(underside, treadMm + PATH_SLAB_MM)
  if (above?.floorId && !above.spaceId && above.normal.z > 0 && above.kind !== 'excavation-floor' &&
      geology.terrainIntervalsAt(above.floorId, p, 'excavated').some(part =>
        part.bottomElevationMm <= underside && part.topElevationMm >= underside)) return { host: above.floorId, bottom: underside }
}

function shortFooting(geology: GeologyV2, points: Corners<PointMm>, a: number, b: number): Corners<number> | undefined {
  const deck = [a, b, b, a]
  const first = rockContact(geology, points[0], a)
  if (!first) return
  const bearing = (p: PointMm, level: number) => {
    const contact = rockContact(geology, p, level)
    if (contact?.host === first.host) return contact.bottom
  }
  const second = bearing(points[1], b), third = bearing(points[2], b), fourth = bearing(points[3], a)
  if (second === undefined || third === undefined || fourth === undefined) return
  const base = [first.bottom, second, third, fourth] as const
  // Verify the front, back, longitudinal edges and the interior before
  // joining these contacts with a solid skirt. Each side can bear separately.
  const probes = points.map((point, i) => ({ point, plane: base[i], contact: base[i] }))
  let sink = 0
  for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]]) {
    const point = mixPoint(points[i], points[j], .5), plane = mix(base[i], base[j], .5)
    const contact = bearing(point, mix(deck[i], deck[j], .5))
    if (contact === undefined) return
    sink = Math.max(sink, plane - contact)
    probes.push({ point, plane, contact })
  }
  // Seat the planar underside at dips between its corners, within the
  // sampled rock's thickness and the same short-distance limit.
  const drop = Math.ceil(sink - contactToleranceMm)
  const bottom = [base[0] - drop, base[1] - drop, base[2] - drop, base[3] - drop] as const
  if (!bottom.some((height, i) => height < deck[i] - PATH_SLAB_MM - contactToleranceMm) ||
      bottom.some((height, i) => deck[i] - PATH_SLAB_MM - height > MAX_FOOTING_DROP_MM + contactToleranceMm)) return
  for (const { point, plane, contact } of probes) {
    if (plane - drop >= contact - 1) continue
    if (!geology.terrainIntervalsAt(first.host, point, 'excavated').some(part =>
      part.topElevationMm >= contact - contactToleranceMm && part.bottomElevationMm <= plane - drop + contactToleranceMm)) return
  }

  // An opening narrower than the probes can still cross this footprint.
  const xs = points.map(p => p.x), ys = points.map(p => p.y)
  const x = Math.min(...xs), y = Math.min(...ys), low = Math.min(...bottom), high = Math.max(a, b) - PATH_SLAB_MM
  if (geology.facetsIn(first.host, { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }, low)
    .some(face => !!face.spaceId && Math.min(face.a.elevationMm, face.b.elevationMm, face.c.elevationMm) < high)) return
  return bottom
}

// Diagnostics, walking and the 3D surface all measure the same stair treads.
// Retain only completed samples of the immutable geological projection.
// Check the authored path as well, since drafts may replace individual points.
type Seat = Corners<number> | undefined
const measuredFootings = new WeakMap<GeologyV2, WeakMap<PathV2, { key: string; seats: Seat[] }>>()
const footingKey = (view: WorldViewV2, path: PathV2) => JSON.stringify([view.sourceId, view.audience, view.floor.id, path])

/** The caller has already verified both complete immutable projections.
 * Copy only finished numeric measurements, without retaining their paths. */
export function copyFootings(source: GeologyV2, target: GeologyV2, from: WorldViewV2, to: WorldViewV2) {
  const previous = measuredFootings.get(source)
  if (!previous) return
  let cache = measuredFootings.get(target)
  if (!cache) measuredFootings.set(target, cache = new WeakMap())
  for (const [i, path] of from.paths.entries()) {
    const entry = previous.get(path), next = to.paths[i]
    if (!entry || cache.has(next) || entry.key !== footingKey(from, path)) continue
    cache.set(next, { key: footingKey(to, next), seats: entry.seats.map(seat => seat && [...seat] as const) })
  }
}

/** Subdivide straight ramps so supported terrain under one end cannot fill a
 * void under the other. A mitred bend retains its original walking planes. */
export function inclinedPathSpans(view: WorldViewV2, path: PathV2, geology = geologyForView(view)): InclinedSpan[] {
  return finishTerrain(inclinedPathSteps(view, path, geology))
}

function* inclinedPathSteps(view: WorldViewV2, path: PathV2, geology: GeologyV2): Generator<void, InclinedSpan[]> {
  if (path.kind !== 'stairs' && path.kind !== 'ramp') return []
  const spans = terrainPathSpans(path)
  if (!masonry.has(path.material) || path.bridgeProfile || isLayerHidden(view.layers, path.layerId)) return spans
  let cache = measuredFootings.get(geology)
  if (!cache) measuredFootings.set(geology, cache = new WeakMap())
  const key = footingKey(view, path)
  const previous = cache.get(path)
  const reuse = previous?.key === key
  const seats = reuse ? previous.seats : []
  let cursor = 0
  const footing = (points: Corners<PointMm>, a: number, b: number) => {
    if (reuse) {
      const seat = seats[cursor++]
      return seat && [...seat] as const
    }
    const seat = shortFooting(geology, points, a, b)
    seats.push(seat && [...seat] as const)
    return seat
  }
  const result: InclinedSpan[] = []
  for (const span of spans) {
    const { start, end, startHeightMm, endHeightMm } = span
    const axis = difference(end.center, start.center)
    const length = end.distanceMm - start.distanceMm
    const straight = Math.abs(dot(axis, difference(start.left, start.center))) <= length * contactToleranceMm &&
      Math.abs(dot(axis, difference(end.left, end.center))) <= length * contactToleranceMm
    const count = path.kind === 'ramp' && straight ? Math.min(128, Math.max(1, Math.ceil(length / 500))) : 1
    const sections: PathSectionMm[] = [start]
    for (let i = 1; i < count; i++) {
      const t = i / count
      sections.push({ center: mixPoint(start.center, end.center, t), left: mixPoint(start.left, end.left, t),
        right: mixPoint(start.right, end.right, t), distanceMm: mix(start.distanceMm, end.distanceMm, t) })
    }
    sections.push(end)
    const parts: InclinedSpan[] = []
    for (let i = 0; i < count; i++) {
      // Intersecting even a short tread may visit several stacked rock faces.
      if (!reuse && i % 4 === 0) yield
      const s = sections[i], e = sections[i + 1], a = mix(startHeightMm, endHeightMm, i / count), b = mix(startHeightMm, endHeightMm, (i + 1) / count)
      const left = footing([s.left, e.left, e.center, s.center], a, b)
      const right = footing([s.center, e.center, e.right, s.right], a, b)
      parts.push({ start: s, end: e, startHeightMm: a, endHeightMm: b, ...(left || right ? { footings: [left, right] } : {}) })
    }
    if (parts.some(part => part.footings)) result.push(...parts)
    else result.push(span)
  }
  if (!reuse) cache.set(path, { key, seats })
  return result
}

export function covers(solid: Solid, point: PointMm) {
  return solid.rings[0].contains(point) && !solid.rings.some((ring, i) => i > 0 && ring.contains(point, false))
}

export function surfaceBlocks(part: Solid, purpose: TracePurposeV2) {
  if (part.kind === 'water') return purpose === 'spill' || purpose === 'pick'
  if (purpose === 'sight' || purpose === 'light') return part.sight !== false
  if (purpose === 'movement' || purpose === 'camera') return part.movement !== false
  return true
}

export function interpolateSpace(a: WorldPointMm, b: WorldPointMm, t: number): WorldPointMm {
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), elevationMm: a.elevationMm + t * (b.elevationMm - a.elevationMm) }
}

/** Intersect both affine faces and each boundary segment, including mask holes. */
export function traceSolid(part: Solid, a: WorldPointMm, b: WorldPointMm): Contact | undefined {
  let hit: Contact | undefined
  const face = (level: Level, normal: SpatialNormalV2) => {
    const da = a.elevationMm - level(a), db = b.elevationMm - level(b)
    const t = da / (da - db)
    if (t >= 0 && t <= 1 && (!hit || t < hit.t) && covers(part, interpolateSpace(a, b, t))) hit = { t, normal }
  }
  const n = part.normal
  face(part.top, n)
  if (part.kind === 'water') return hit
  face(part.bottom, part.bottomNormal ?? { x: -n.x, y: -n.y, z: -n.z })
  const dx = b.x - a.x, dy = b.y - a.y
  const bounds = segmentBounds(a, b)
  for (const [i, ring] of part.rings.entries()) {
    ring.index.search(bounds, edge => {
      const { startMm: c, flow, lengthMm, outward } = edge
      const det = dx * flow.y - dy * flow.x
      if (Math.abs(det) < 1e-9) return
      const t = ((c.x - a.x) * flow.y - (c.y - a.y) * flow.x) / det
      if (t < 0 || t > 1 || (hit && hit.t <= t)) return
      const s = ((c.x - a.x) * dy - (c.y - a.y) * dx) / det
      if (s < -0.0001 || s > lengthMm + 0.0001) return
      const p = interpolateSpace(a, b, t)
      if (p.elevationMm < part.bottom(p) || p.elevationMm > part.top(p)) return
      hit = { t, normal: { x: i ? -outward.x : outward.x, y: i ? -outward.y : outward.y, z: 0 } }
    })
  }
  return hit
}

export function facetsOf(part: Solid) {
  if (part.facets) return part.facets
  const facets: TriangleMm[] = []
  const vertices: PointMm[] = [], holes: number[] = []
  const base = (p: PointMm) => ({ ...p, elevationMm: part.bottom(p) })
  const top = (p: PointMm) => ({ ...p, elevationMm: part.top(p) })
  for (const [i, ring] of part.rings.entries()) {
    if (i) holes.push(vertices.length)
    for (const [j, a] of ring.points.entries()) {
      const b = ring.points[(j + 1) % ring.points.length]
      vertices.push(a)
      facets.push({ a: base(a), b: base(b), c: top(b) }, { a: base(a), b: top(b), c: top(a) })
    }
  }
  const indices = earcut(vertices.flatMap(p => [p.x, p.y]), holes, 2)
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]]
    facets.push({ a: top(a), b: top(b), c: top(c) }, { a: base(a), b: base(c), c: base(b) })
  }
  part.facets = facets
  return facets
}

function wallPieces(wall: WallV2, add: (src: SolidSource, ring: PointMm[], low: number, high: number) => void) {
  const length = wallLengthMm(wall)
  if (!length) return
  const u = (wall.endMm.x - wall.startMm.x) / length, v = (wall.endMm.y - wall.startMm.y) / length
  const half = wall.thicknessMm / 2
  const at = (d: number, dir: number) => ({ x: wall.startMm.x + d * u - dir * v * half, y: wall.startMm.y + d * v + dir * u * half })
  const source: SolidSource = { floorId: wall.floorId, spaceId: wall.spaceId, entityId: wall.id, kind: 'wall',
    sight: wall.blocksSight, movement: wall.blocksMovement }
  const start = wall.elevationMm, top = start + wall.heightMm
  function emit(a: number, b: number, low = start, high = top, src = source) {
    if (a < b && low < high) add(src, [at(a, -1), at(b, -1), at(b, 1), at(a, 1)], low, high)
  }
  let cursor = 0
  for (const door of wall.openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm)) {
    if (door.secret && !door.revealed) continue
    const a = Math.max(cursor, door.centerOffsetMm - door.widthMm / 2), b = Math.min(length, door.centerOffsetMm + door.widthMm / 2)
    const sill = start + door.sillMm, head = sill + door.heightMm
    emit(cursor, a)
    emit(a, b, start, sill)
    emit(a, b, head, top)
    const sight = effectiveOpeningBlocksSight(door), movement = effectiveOpeningBlocksMovement(door)
    if (sight || movement) emit(a, b, sill, head, { ...source, sight, movement, entityId: door.id })
    cursor = Math.max(cursor, b)
  }
  emit(cursor, length)
}

export function spatialSolids(views: readonly WorldViewV2[], masks: readonly ResolvedMaskVolumeV2[], geology: GeologyV2,
  editingSupport = false) {
  return finishTerrain(spatialSolidSteps(views, masks, geology, editingSupport))
}

export function* spatialSolidSteps(views: readonly WorldViewV2[], masks: readonly ResolvedMaskVolumeV2[], geology: GeologyV2,
  editingSupport = false) {
  // Most treads and wall fragments miss every point and sight ray. Index
  // their bounds first and materialize exact rings only on a candidate hit.
  type Part = { bounds: BoundsMm; ring: PointMm[]; holes?: PointMm[][]; solid: Solid }
  const parts: Part[] = []
  function resolve({ ring, holes, solid }: Part) {
    if (!solid.rings.length) solid.rings = holes?.length ? [fluidRing(ring), ...holes.map(fluidRing)] : [fluidRing(ring)]
    return solid
  }
  let batch = 0
  function add(src: SolidSource, ring: PointMm[], low: number, high: number, holes?: PointMm[][]) {
    if (ring.length < 3 || !Number.isFinite(low + high)) return
    parts.push({ bounds: ringBounds(ring), ring, holes, solid: { ...src, rings: [], bottom: () => low, top: () => high, normal: up } })
  }
  for (const view of views) {
    const floorId = view.floor.id
    const visible = (item: { layerId?: Id }) => !isLayerHidden(view.layers, item.layerId)
    const source = (item: { id: Id; spaceId?: Id }, kind: SpatialSurfaceKindV2) => ({ floorId, entityId: item.id, spaceId: item.spaceId, kind })
    const heights = new Map<Id, number>()
    const buildings = new Map(view.buildings.map(b => [b.id, b]))
    const rooms = new Map(view.rooms.filter(visible).map(room => [room.id, room]))
    for (const wall of view.walls) {
      if (++batch % 48 === 0) yield
      if (!visible(wall)) continue
      wallPieces(wall, add)
      for (const room of wall.roomIds) heights.set(room, Math.max(heights.get(room) ?? 0, wall.heightMm))
      if (editingSupport && wall.roomIds.length === 1) {
        const room = rooms.get(wall.roomIds[0])
        const building = buildings.get(room?.buildingId ?? '')
        const count = room?.storeySection?.storeys ?? room?.frontage?.storeys ?? building?.profile?.storeys ?? 1
        const step = room?.storeySection?.heightMm ?? building?.profile?.storeyHeightMm ?? wall.heightMm
        const extend = count * step - wall.heightMm
        if (extend > 0) wallPieces({ ...wall, elevationMm: wall.elevationMm + wall.heightMm, heightMm: extend, openings: [] }, add)
      }
    }
    for (const room of view.rooms) {
      if (++batch % 48 === 0) yield
      if (!visible(room)) continue
      const base = room.elevationMm
      add(source(room, 'floor'), room.polygonMm, base - 100, base)
      const building = buildings.get(room.buildingId ?? '')
      const roof = room.frontage?.roof ?? building?.roof
      if (!roof || roof.style === 'none' || room.storeySection?.hasRoof === false) continue
      const height = room.storeySection?.heightMm ?? building?.profile?.storeyHeightMm ?? heights.get(room.id) ?? 3000
      const storeys = room.storeySection ? 1 : room.frontage?.storeys ?? building?.profile?.storeys ?? 1
      const roofBase = base + height * storeys
      add(source(room, 'roof'), room.polygonMm, roofBase, roofBase + 100)
    }
    const cavities = new Set(view.excavations?.map(c => c.id))
    for (const prop of view.props) {
      if (++batch % 48 === 0) yield
      if (!visible(prop) || (prop.isDecoration && !(editingSupport && prop.modelAssetId)) || prop.growth ||
          prop.volumeKind === 'flat' || prop.layer === 'ground') continue
      const { positionMm: p, sizeMm, scale = 1 } = prop
      if (sizeMm.height * scale < 100) continue
      const base = hasAbsolutePropElevation(prop) || prop.roomId || prop.mount || prop.pinnedMount || (prop.spaceId && cavities.has(prop.spaceId))
        ? prop.elevationMm : (geology.groundAt(floorId, p, prop.spaceId, prop.supportElevationMm) ?? view.floor.elevationMm) + prop.elevationMm - view.floor.elevationMm
      const w = sizeMm.width * scale / 2, d = sizeMm.depth * scale / 2
      const { cos, sin } = propRotationAxes(prop.rotationDeg)
      const box = () => [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) => ({ x: p.x + x * cos - y * sin, y: p.y + x * sin + y * cos }))
      for (const ring of prop.joint ? propJointFootprintsMm(prop) : [box()]) {
        add(source(prop, 'prop'), ring, base, base + sizeMm.height * scale)
      }
    }
    for (const path of view.paths) {
      if (!visible(path) || path.kind === 'road') continue
      yield
      const bridge = effectiveBridgeDeck(view, path, p => geology.groundAt(floorId, p, path.spaceId, path.supportElevationMm))
      const deck = source(path, path.kind)
      const triangle = (a: PointMm, b: PointMm, c: PointMm, ah: number, bh: number, ch: number,
        ba = ah - PATH_SLAB_MM, bb = bh - PATH_SLAB_MM, bc = ch - PATH_SLAB_MM) => {
        const dx = b.x - a.x, dy = b.y - a.y, ux = c.x - a.x, uy = c.y - a.y
        const det = dx * uy - dy * ux
        if (Math.abs(det) < 1e-7) return
        const plane = (h: number, riseB: number, riseC: number, sign: number) => {
          const gx = (riseB * uy - riseC * dy) / det, gy = (dx * riseC - ux * riseB) / det
          const nz = sign / Math.hypot(gx, gy, 1)
          return { level: (p: PointMm) => h + (p.x - a.x) * gx + (p.y - a.y) * gy, normal: { x: -gx * nz, y: -gy * nz, z: nz } }
        }
        const top = plane(ah, bh - ah, ch - ah, 1), bottom = plane(ba, bb - ba, bc - ba, -1)
        const ring = [a, b, c]
        parts.push({ bounds: ringBounds(ring), ring, solid: { ...deck, rings: [], top: top.level, bottom: bottom.level,
          normal: top.normal, bottomNormal: bottom.normal } })
      }
      const spans: InclinedSpan[] = path.kind === 'bridge' ? terrainPathSpans(path, bridge) : yield* inclinedPathSteps(view, path, geology)
      for (const { start, end, startHeightMm: a, endHeightMm: b, sideHeightsMm, footings } of spans) {
        if (++batch % 24 === 0) yield
        const [al, ar, bl, br] = sideHeightsMm ?? [a, a, b, b]
        const [left, right] = footings ?? []
        triangle(start.left, end.left, end.center, al, bl, b, left?.[0], left?.[1], left?.[2])
        triangle(start.left, end.center, start.center, al, b, a, left?.[0], left?.[2], left?.[3])
        triangle(start.center, end.center, end.right, a, b, br, right?.[0], right?.[1], right?.[2])
        triangle(start.center, end.right, start.right, a, br, ar, right?.[0], right?.[2], right?.[3])
      }
    }
    for (const area of view.terrainAreas) {
      if (area.kind !== 'water' || !visible(area)) continue
      const level = getFluidSurfaceElevationMm(view, area)
      add(source(area, 'water'), area.polygonMm, level, level)
    }
    if (editingSupport) {
      for (const pier of view.derivedRelations?.waterfronts ?? []) {
        for (const polygon of pier.platforms) {
          add(source(pier, 'bridge'), polygon.outerMm, pier.elevationMm - PATH_SLAB_MM, pier.elevationMm, polygon.holesMm)
        }
        for (const { polygon, elevationMm } of pier.steps ?? []) {
          add(source(pier, 'stairs'), polygon.outerMm, elevationMm - PATH_SLAB_MM, elevationMm, polygon.holesMm)
        }
      }
    }
  }
  for (const mask of masks) add({ kind: 'privacy-mask', entityId: mask.id, floorId: mask.floorId },
    mask.outerMm, mask.bottomElevationMm, mask.topElevationMm, mask.holesMm)
  if (parts.length >= 256) yield
  const index = spatialIndex(parts, p => p.bounds)
  return {
    at: (p: PointMm, visit: (part: Solid) => void) => index.search(pointBounds(p), item => {
      const part = resolve(item)
      if (covers(part, p)) visit(part)
    }),
    along: (a: PointMm, b: PointMm, r: number, visit: (part: Solid) => boolean | void) =>
      index.search(padBounds(segmentBounds(a, b), r), item => visit(resolve(item))),
    // A diagonal ray's axis-aligned box can straddle a whole building.
    // Test the remaining separating axis before resolving wall/tread rings.
    // Keep a margin larger than the edge tolerance used in traceSolid.
    onRay(a: PointMm, b: PointMm, visit: (part: Solid) => boolean | void) {
      const dx = b.x - a.x, dy = b.y - a.y
      const u = Math.abs(dx), v = Math.abs(dy), slack = .002 * (u + v)
      return index.search(segmentBounds(a, b), item => {
        const { x, y, width, height } = item.bounds
        const side = dx * (2 * (y - a.y) + height) - dy * (2 * (x - a.x) + width)
        if (Math.abs(side) <= u * height + v * width + slack) return visit(resolve(item))
      })
    },
  }
}
