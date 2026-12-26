import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import type {
  Audience, FloorV2, Id, PointMm, PrivacyMaskV2, ResolvedMaskPolygonV2,
  TerrainAreaV2, WorldDocumentV2, WorldViewV2,
} from '../world.js'
import type { ResolvedMaskVolumeV2, SpaceMembershipV2, WorldPointMm } from './types.js'
import { BUILTIN_THEME_PACK_IDS } from '../pack-labels.js'

/** A private or missing ground host also hides dependent storeys. Cycles fail closed. */
export function visibleAudienceFloors(doc: WorldDocumentV2, audience: Audience): readonly FloorV2[] {
  if (audience === 'gm') return doc.floors
  const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
  const allowed = new Map<Id, boolean>()
  function visible(floor?: FloorV2): boolean {
    if (!floor || floor.visibility === 'gm') return false
    if (allowed.has(floor.id)) return allowed.get(floor.id)!
    allowed.set(floor.id, false)
    const value = floor.surfaceHostFloorId === undefined || visible(floors.get(floor.surfaceHostFloorId))
    allowed.set(floor.id, value)
    return value
  }
  const filtered = doc.floors.filter(visible)
  return filtered.length === doc.floors.length ? doc.floors : filtered.map((floor, index) => ({ ...floor, index }))
}

/** Safe landing page for a player with no access to the requested floor. */
export function emptyPlayerView(_doc: WorldDocumentV2): WorldViewV2 {
  const boundsMm = { x: 0, y: 0, width: 1000, height: 1000 }
  return {
    sourceId: 'empty-player', name: '', packId: BUILTIN_THEME_PACK_IDS[0], audience: 'player',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 45 },
    floor: { id: 'empty-player', name: '', index: 0, elevationMm: 0, boundsMm, terrainDomain: 'none' },
    boundsMm, rooms: [], buildings: [], walls: [], terrainAreas: [], paths: [], props: [], lights: [],
    notes: [], privacyMasks: [], assets: {},
  }
}

export function onRingBoundary(point: PointMm, ring: PointMm[]) {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return (b.x - a.x) * (point.y - a.y) === (b.y - a.y) * (point.x - a.x)
      && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x)
      && point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y)
  })
}

/** The boundary is excluded. Shared walls and door thresholds belong to neither room interior. */
export function pointInPolygonMm(pt: PointMm, poly: PointMm[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]
    const b = poly[i]
    const cross = (b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x)
    if (cross === 0 && pt.x >= Math.min(a.x, b.x) && pt.x <= Math.max(a.x, b.x)
      && pt.y >= Math.min(a.y, b.y) && pt.y <= Math.max(a.y, b.y)) return false
    if ((a.y > pt.y) !== (b.y > pt.y) && (b.y > a.y ? cross > 0 : cross < 0)) inside = !inside
  }
  return inside
}

export function pointInResolvedMask(mask: ResolvedMaskPolygonV2, point: PointMm): boolean {
  return (pointInPolygonMm(point, mask.outerMm) || onRingBoundary(point, mask.outerMm))
    && !mask.holesMm.some(hole => pointInPolygonMm(point, hole))
}

function inRing(point: PointMm, ring: PointMm[]) {
  return pointInPolygonMm(point, ring) || onRingBoundary(point, ring)
}

/** Height samples are shared between all patches. Keep interpolation neighbours of public
 * patches, and remove the rest when the same field describes private floating islands. */
function publicPatches(floor: FloorV2, areas: TerrainAreaV2[]): FloorV2 {
  const visible = { ...floor }
  const polygons = areas.map(area => area.polygonMm)
  if (!polygons.length) {
    delete visible.heightfield
    delete visible.nature
    return visible
  }
  if (floor.nature) {
    visible.nature = { ...floor.nature, strokes: floor.nature.strokes.filter(stroke =>
      stroke.pointsMm.every(point => polygons.some(poly => inRing(point, poly)))) }
  }
  const field = floor.heightfield
  if (!field) return visible
  const { cols, rows, cellSizeMm: cell, originMm, rleMm } = field
  const keep = new Uint8Array(cols * rows)
  for (const ring of polygons) {
    // Include every cell touched by an edge (even very narrow patches) plus the interior.
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) / cell))
      // Clip distant edges to the sampled area before rasterising. A map or a
      // drawing can be much wider than its (at most 257² vertex) heightfield.
      let start = 0, end = steps
      for (const axis of ['x', 'y'] as const) {
        const delta = b[axis] - a[axis]
        if (!delta) continue
        const dimension = axis === 'x' ? cols : rows
        const s1 = (originMm[axis] - 2 * cell - a[axis]) / delta * steps
        const s2 = (originMm[axis] + (dimension + 1) * cell - a[axis]) / delta * steps
        start = Math.max(start, Math.floor(Math.min(s1, s2)))
        end = Math.min(end, Math.ceil(Math.max(s1, s2)))
      }
      for (let s = start; s <= end; s++) {
        const x = Math.floor((a.x + (b.x - a.x) * s / steps - originMm.x) / cell)
        const y = Math.floor((a.y + (b.y - a.y) * s / steps - originMm.y) / cell)
        if (x < -2 || x > cols) continue
        for (let row = Math.max(0, y - 1); row <= Math.min(rows - 1, y + 2); row++) {
          keep.fill(1, row * cols + Math.max(0, x - 1), row * cols + Math.min(cols, x + 3))
        }
      }
    }
    const ys = ring.map(p => p.y)
    const last = Math.min(rows - 1, Math.ceil((Math.max(...ys) - originMm.y) / cell))
    for (let row = Math.max(0, Math.floor((Math.min(...ys) - originMm.y) / cell)); row <= last; row++) {
      const y = originMm.y + row * cell
      const crossing: number[] = []
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length]
        if ((a.y > y) === (b.y > y)) continue
        crossing.push((a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y) - originMm.x) / cell)
      }
      crossing.sort((a, b) => a - b)
      for (let i = 1; i < crossing.length; i += 2) {
        const left = Math.max(0, Math.floor(crossing[i - 1])), right = Math.min(cols, Math.ceil(crossing[i]) + 1)
        if (right > left) keep.fill(1, row * cols + left, row * cols + right)
      }
    }
  }
  const data: number[] = []
  for (let i = 0, k = 0; i < rleMm.length; i += 2) {
    for (let n = 0; n < rleMm[i]; n++, k++) {
      const value = keep[k] ? rleMm[i + 1] : 0
      if (data.at(-1) === value) data[data.length - 2]++
      else data.push(1, value)
    }
  }
  visible.heightfield = { ...field, rleMm: data }
  return visible
}

type Member = SpaceMembershipV2 & { id: Id; floorId: Id }

/** Resolve *ownership* before legacy room masks or any automatic relations. A removed
 * excavation restores its solid host and must not leave even a black footprint. */
export function spatialDocument(doc: WorldDocumentV2, audience: Audience, concealed?: ReadonlySet<Id>): WorldDocumentV2 {
  if (audience === 'gm') return doc
  const floors = visibleAudienceFloors(doc, audience)
  const floorIds = new Set(floors.map(floor => floor.id))
  const spaces = new Map([...doc.terrainAreas.filter(area => area.kind === 'ground'),
    ...doc.excavations ?? [], ...doc.enclosures ?? [], ...doc.escarpments ?? []].map(space => [space.id, space]))
  const access = new Map<Id, boolean>()
  function accessible(entity: Member): boolean {
    if (!floorIds.has(entity.floorId) || concealed?.has(entity.id)) return false
    if (entity.spaceId === undefined) return true
    const id = entity.spaceId
    if (access.has(id)) return access.get(id)!
    access.set(id, false)
    const space = spaces.get(id)
    const allowed = !!space && space.visibility === 'public'
      && (!('terrainFloorId' in space) || floorIds.has(space.terrainFloorId)) && accessible(space)
    access.set(id, allowed)
    return allowed
  }
  const published = <T extends Member & { visibility: string }>(item: T) => item.visibility === 'public' && accessible(item)
  const removedRooms = new Set(doc.rooms.filter(room => !accessible(room)).map(room => room.id))
  const rooms = doc.rooms.filter(room => !removedRooms.has(room.id)).map(room => {
    const section = room.storeySection
    if (!section || section.hasRoof || !removedRooms.size) return room
    // Once an upper storey is removed, the public lower section must be
    // complete in its own right, without the open shaft of a hidden neighbour.
    const lostAbove = doc.rooms.some(above => removedRooms.has(above.id)
      && above.storeySection?.sourceRoomId === (section.sourceRoomId ?? room.id)
      && above.storeySection?.storeyNumber === section.storeyNumber + section.storeys)
    return lostAbove ? { ...room, storeySection: { ...section, hasRoof: true } } : room
  })
  const occupant = (item: Member & { roomId?: Id }) => accessible(item) && (!item.roomId || !removedRooms.has(item.roomId))
  const terrainAreas = doc.terrainAreas.filter(published)
  // A cave floor is an interior finish. It cannot reveal private island
  // samples, or erase a public sculpt-only island when the cave is hidden.
  const surfacePatch = (area: TerrainAreaV2, floorId: Id) => {
    if (area.floorId !== floorId || area.kind !== 'ground') return false
    const owner = area.spaceId && spaces.get(area.spaceId)
    return !owner || !('terrainFloorId' in owner)
  }
  const environment = { ...doc.environment }
  if (environment.landscape && !floorIds.has(environment.landscape.baseFloorId)) delete environment.landscape
  const cameraViewpoints = doc.cameraViewpoints?.filter(published)
  const opening = doc.opening3D
  const opening3D = (opening?.kind === 'composition' ? floorIds.has(opening.floorId)
    : cameraViewpoints?.some(v => v.id === opening?.viewpointId)) ? opening : undefined
  // Whitelist fields. Raw extension payloads must never be spread, evaluated or
  // attached to this intermediate projection (the registry reads descriptors).
  return {
    format: doc.format, schemaVersion: doc.schemaVersion, id: doc.id, name: doc.name, packId: doc.packId,
    grid: doc.grid, relations: doc.relations, assets: doc.assets, environment,
    floors: floors.map(floor => floor.terrainDomain === 'patches'
      && doc.terrainAreas.some(area => surfacePatch(area, floor.id) && !published(area))
      ? publicPatches(floor, terrainAreas.filter(area => surfacePatch(area, floor.id))) : floor),
    escarpments: doc.escarpments?.filter(published),
    excavations: doc.excavations?.filter(item => published(item) && floorIds.has(item.terrainFloorId)),
    enclosures: doc.enclosures?.filter(published), cameraViewpoints, opening3D, rooms, terrainAreas,
    buildings: doc.buildings.filter(accessible),
    walls: doc.walls.filter(accessible).map(wall => wall.roomIds.some(id => removedRooms.has(id))
      ? { ...wall, openings: [], surfaceAssetRef: undefined } : wall),
    paths: doc.paths.filter(accessible), props: doc.props.filter(occupant), lights: doc.lights.filter(occupant),
    privacyMasks: doc.privacyMasks.filter(accessible), notes: doc.notes.filter(accessible),
    ...(doc.decals?.length ? { decals: doc.decals.filter(accessible) } : {}),
  }
}

export function toRing(points: PointMm[]): Ring {
  return points.map(({ x, y }) => [x, y])
}

export function polygon(points: PointMm[]): Polygon {
  return [toRing(points)]
}

function ringPoints(ring: Ring): PointMm[] {
  return ring.slice(0, -1).map(([x, y]) => ({ x, y }))
}

function resolvedMasks(shapes: MultiPolygon, floorId: Id, prefix: string): ResolvedMaskPolygonV2[] {
  return shapes.map(([outer, ...holes], index) => ({
    id: `${prefix}:${index}`, floorId, outerMm: ringPoints(outer), holesMm: holes.map(ringPoints),
  }))
}

function gmMasks(masks: PrivacyMaskV2[], publicRooms: Polygon[]): ResolvedMaskPolygonV2[] {
  return masks.flatMap(mask => {
    const subject = polygon(mask.polygonMm)
    const shapes = mask.preservePublicRooms && publicRooms.length
      ? polygonClipping.difference(subject, ...publicRooms)
      : polygonClipping.union(subject)
    return resolvedMasks(shapes, mask.floorId, mask.id)
  })
}

const legacyHeight = 2650

/** Union only within a common elevation interval. Independent covers must not create
 * an opaque column across a publicly visible gap between two storeys. */
export function resolvePrivacyVolumes(doc: WorldDocumentV2, audience: Audience) {
  const result: ResolvedMaskVolumeV2[] = []
  const elevated = new Set<ResolvedMaskVolumeV2>()
  function append(floor: FloorV2, masks: PrivacyMaskV2[], extended: boolean) {
    const rooms = doc.rooms.filter(room => room.floorId === floor.id)
    const publicRooms = rooms.filter(room => room.visibility === 'public')
    const bottom = (mask: PrivacyMaskV2) => mask.bottomElevationMm ?? floor.elevationMm
    const top = (mask: PrivacyMaskV2) => mask.topElevationMm ?? floor.elevationMm + legacyHeight
    if (audience === 'gm') {
      for (const mask of masks) {
        const from = bottom(mask), to = top(mask)
        const split = mask.bottomElevationMm !== undefined && mask.preservePublicRooms
        const cuts = new Set([from, to])
        if (split) for (const room of publicRooms) {
          for (const h of [room.elevationMm, room.elevationMm + legacyHeight]) if (h > from && h < to) cuts.add(h)
        }
        const steps = [...cuts].sort((a, b) => a - b)
        let sequence = 0
        for (let i = 1; i < steps.length; i++) {
          const low = steps[i - 1], high = steps[i]
          const clear = mask.preservePublicRooms ? publicRooms.filter(room => !split
            || (room.elevationMm <= low && room.elevationMm + legacyHeight >= high)).map(room => polygon(room.polygonMm)) : []
          for (const shape of gmMasks([mask], clear)) {
            result.push({ ...shape, id: `${mask.id}:${sequence++}`, bottomElevationMm: low, topElevationMm: high })
          }
        }
      }
      return
    }
    const hidden = extended ? [] : rooms.filter(room => room.visibility !== 'public').map(room => polygon(room.polygonMm))
    const cuts = new Set(masks.flatMap(mask => [bottom(mask), top(mask)]))
    if (hidden.length) {
      cuts.add(floor.elevationMm)
      cuts.add(floor.elevationMm + legacyHeight)
    }
    if (extended && masks.some(mask => mask.preservePublicRooms)) for (const room of publicRooms) {
      cuts.add(room.elevationMm)
      cuts.add(room.elevationMm + legacyHeight)
    }
    const elevations = [...cuts].sort((a, b) => a - b)
    let prior = new Map<string, ResolvedMaskVolumeV2>()
    for (let i = 1; i < elevations.length; i++) {
      const low = elevations[i - 1], high = elevations[i]
      const active = masks.filter(mask => bottom(mask) <= low && top(mask) >= high)
      const subjects = active.map(mask => polygon(mask.polygonMm))
      if (low >= floor.elevationMm && high <= floor.elevationMm + legacyHeight) subjects.push(...hidden)
      if (!subjects.length) continue
      let shapes = polygonClipping.union(subjects[0], ...subjects.slice(1))
      const preserve = active.filter(mask => mask.preservePublicRooms).map(mask => polygon(mask.polygonMm))
      if (preserve.length) {
        const roomsHere = publicRooms.filter(room => !extended
          || (room.elevationMm <= low && room.elevationMm + legacyHeight >= high)).map(room => polygon(room.polygonMm))
        if (roomsHere.length) {
          // A room-preserving cover opens the public parts of its own extent only.
          const clear = polygonClipping.intersection(polygonClipping.union(preserve[0], ...preserve.slice(1)),
            polygonClipping.union(roomsHere[0], ...roomsHere.slice(1)))
          if (clear.length) shapes = polygonClipping.difference(shapes, clear)
        }
      }
      const next = new Map<string, ResolvedMaskVolumeV2>()
      for (const shape of resolvedMasks(shapes, floor.id, 'mask')) {
        const key = JSON.stringify([shape.outerMm, shape.holesMm])
        const prev = prior.get(key)
        if (prev && prev.topElevationMm === low) {
          prev.topElevationMm = high
          next.set(key, prev)
        } else {
          const volume = { ...shape, id: `volume:${result.length}`, bottomElevationMm: low, topElevationMm: high }
          result.push(volume)
          if (extended) elevated.add(volume)
          next.set(key, volume)
        }
      }
      prior = next
    }
  }
  // A legacy mask remains floor-local, even when an explicit volume is added
  // to the same floor. Preserve the independent scopes through clipping.
  for (const floor of doc.floors) {
    const masks = doc.privacyMasks.filter(mask => mask.floorId === floor.id)
    if (!masks.length && (audience === 'gm' || floor.underlay?.visibility !== 'public')) continue
    if (audience === 'gm') append(floor, masks, false)
    else {
      append(floor, masks.filter(mask => mask.bottomElevationMm === undefined), false)
      const explicit = masks.filter(mask => mask.bottomElevationMm !== undefined)
      if (explicit.length) append(floor, explicit, true)
    }
  }
  const ranges = new Map<Id, [number, number][]>()
  const supports = new Map<Id, [number, number]>()
  if (elevated.size) {
    // Entity placement on a host is resolved only after projection. Bound
    // the possible lift using *visible* material and samples here so an
    // elevated mask cannot accidentally publish a lower, pre-lift record.
    const hosts = new Map<Id, [number, number]>()
    for (const floor of doc.floors) {
      ranges.set(floor.id, [[floor.elevationMm, floor.elevationMm + legacyHeight]])
      if (floor.terrainDomain === 'none') continue
      const field = floor.heightfield, bounds = floor.boundsMm
      const covered = field && field.originMm.x <= bounds.x && field.originMm.y <= bounds.y
        && field.originMm.x + (field.cols - 1) * field.cellSizeMm >= bounds.x + bounds.width
        && field.originMm.y + (field.rows - 1) * field.cellSizeMm >= bounds.y + bounds.height
      const rle = field?.rleMm ?? []
      let lo = floor.elevationMm + (covered ? rle[1] ?? 0 : 0), hi = lo
      for (let i = 1; i < rle.length; i += 2) {
        lo = Math.min(lo, floor.elevationMm + rle[i])
        hi = Math.max(hi, floor.elevationMm + rle[i])
      }
      hosts.set(floor.id, [lo, hi])
    }
    const extendHost = (item: { floorId: Id; elevationMm: number; visibility: string }) => {
      const span = hosts.get(item.floorId)
      if (span && item.visibility === 'public') {
        span[0] = Math.min(span[0], item.elevationMm)
        span[1] = Math.max(span[1], item.elevationMm)
      }
    }
    doc.terrainAreas.forEach(extendHost)
    doc.rooms.forEach(extendHost)
    for (const floor of doc.floors) {
      const host = hosts.get(floor.surfaceHostFloorId ?? floor.id)
      if (!host) continue
      ranges.get(floor.id)!.push([host[0], host[1] + legacyHeight])
      supports.set(floor.id, [Math.min(0, host[0] - floor.elevationMm), Math.max(0, host[1] - floor.elevationMm)])
    }
    for (const cut of doc.excavations ?? []) {
      ranges.get(cut.floorId)?.push([cut.bottomElevationMm, cut.bottomElevationMm + Math.min(legacyHeight, cut.clearHeightMm)])
    }
    for (const room of doc.rooms) {
      if (room.visibility === 'public') ranges.get(room.floorId)?.push([room.elevationMm, room.elevationMm + legacyHeight])
    }
  }
  const applies = (mask: ResolvedMaskVolumeV2, floorId: Id, elevationMm?: number, followsGround = false) => {
    if (!elevated.has(mask)) return mask.floorId === floorId
    if (elevationMm !== undefined) {
      const lift = followsGround ? supports.get(floorId) : undefined
      return elevationMm + (lift?.[1] ?? 0) >= mask.bottomElevationMm && elevationMm + (lift?.[0] ?? 0) < mask.topElevationMm
    }
    return !!ranges.get(floorId)?.some(([a, b]) => mask.bottomElevationMm < b && mask.topElevationMm > a)
  }
  return { volumes: result, elevated, applies, supports }
}

export function visibleViewpoints(doc: WorldDocumentV2, audience: Audience, volumes: readonly ResolvedMaskVolumeV2[]) {
  if (audience === 'gm') return doc.cameraViewpoints ?? []
  return (doc.cameraViewpoints ?? []).filter(view => {
    const hidden = (point: WorldPointMm) => volumes.some(mask => point.elevationMm >= mask.bottomElevationMm
      && point.elevationMm <= mask.topElevationMm && pointInResolvedMask(mask, point))
      || doc.rooms.some(room => room.visibility !== 'public' && room.floorId === view.floorId
        && pointInPolygonMm(point, room.polygonMm))
    return !hidden(view.positionMm) && !hidden(view.targetMm) && (!view.arrivalFeetMm || !hidden(view.arrivalFeetMm))
  })
}
