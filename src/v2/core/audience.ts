import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import { resolveExtensionRegistry, type ExtensionOptions } from './extensions.js'
import type {
  Audience,
  BoundsMm,
  Id,
  PointMm,
  PrivacyMaskV2,
  ResolvedMaskPolygonV2,
  WorldDocumentV2,
  WorldViewV2,
} from './world.js'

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
  const outer = mask.outerMm
  const onEdge = () => outer.some((a, i) => {
    const b = outer[(i + 1) % outer.length]
    return (b.x - a.x) * (point.y - a.y) === (b.y - a.y) * (point.x - a.x)
      && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x)
      && point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y)
  })
  return (pointInPolygonMm(point, outer) || onEdge()) && !mask.holesMm.some(hole => pointInPolygonMm(point, hole))
}

function toRing(points: PointMm[]): Ring {
  return points.map(({ x, y }) => [x, y])
}

function polygon(points: PointMm[]): Polygon {
  return [toRing(points)]
}

/** Prepare the resolved masks once when testing multiple footprints against the same view. */
export function createUnmaskedAreaTest(masks: readonly ResolvedMaskPolygonV2[]): (points: PointMm[]) => boolean {
  const clips = masks.map(mask => [mask.outerMm, ...mask.holesMm].map(toRing))
  return points => points.length >= 3 && polygonClipping.difference(polygon(points), ...clips).length > 0
}

function ringPoints(ring: Ring): PointMm[] {
  return ring.slice(0, -1).map(([x, y]) => ({ x, y }))
}

function resolvedMasks(shapes: MultiPolygon, floorId: Id, prefix: string): ResolvedMaskPolygonV2[] {
  return shapes.map(([outer, ...holes], index) => ({
    id: `${prefix}:${index}`,
    floorId,
    outerMm: ringPoints(outer),
    holesMm: holes.map(ringPoints),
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

function enclosingBounds(points: Iterable<PointMm>, origin: PointMm): BoundsMm {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { x, y } of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  if (minX === Infinity) return { x: origin.x, y: origin.y, width: 1, height: 1 }
  const x = Math.floor(minX)
  const y = Math.floor(minY)
  return { x, y, width: Math.max(1, Math.ceil(maxX) - x), height: Math.max(1, Math.ceil(maxY) - y) }
}

export function filterWorldForAudience(
  doc: WorldDocumentV2, audience: Audience, floorOrOptions?: Id | ExtensionOptions, options?: ExtensionOptions,
): WorldViewV2 {
  const floorId = typeof floorOrOptions === 'string' ? floorOrOptions : undefined
  const registry = resolveExtensionRegistry(typeof floorOrOptions === 'object' ? floorOrOptions : options)
  const floor = floorId === undefined ? doc.floors[0] : doc.floors.find(candidate => candidate.id === floorId)
  if (!floor) throw new Error(`World floor not found${floorId === undefined ? '' : `: ${floorId}`}`)

  const player = audience === 'player'
  const visibleFloor = { ...floor, boundsMm: { ...floor.boundsMm } }
  if (floor.heightfield) {
    const { originMm, rleMm } = floor.heightfield
    visibleFloor.heightfield = { ...floor.heightfield, originMm: { ...originMm }, rleMm: rleMm.slice() }
  }
  if (player && floor.underlay && floor.underlay.visibility !== 'public') {
    delete visibleFloor.underlay
  } else if (floor.underlay) {
    visibleFloor.underlay = { ...floor.underlay, boundsMm: { ...floor.underlay.boundsMm } }
  }
  const onFloor = (entity: { floorId: Id }) => entity.floorId === floor.id
  const visibleOnFloor = (entity: { floorId: Id; visibility: string }) =>
    onFloor(entity) && (!player || entity.visibility === 'public')
  const floorRooms = doc.rooms.filter(onFloor)
  const publicRooms = floorRooms.filter(room => room.visibility === 'public')
  const publicRoomIds = new Set(publicRooms.map(room => room.id))
  const privateRooms = doc.rooms.filter(room => room.visibility !== 'public')
  const privateRoomIds = new Set(privateRooms.map(room => room.id))
  const hiddenRooms = privateRooms.filter(onFloor)
  const inHiddenRoom = (position: PointMm) => hiddenRooms.some(room => pointInPolygonMm(position, room.polygonMm))
  const visibleOccupant = (entity: { floorId: Id; visibility: string; roomId?: Id; positionMm: PointMm }) =>
    visibleOnFloor(entity) && (!player || ((entity.roomId === undefined || !privateRoomIds.has(entity.roomId))
      && !inHiddenRoom(entity.positionMm)))

  const buildings = doc.buildings.filter(visibleOnFloor).flatMap(building => {
    if (!player) return [building]
    const roomIds = building.roomIds.filter(id => publicRoomIds.has(id))
    if (!roomIds.length) return []
    const roof = { ...building.roof }
    const chimney = roof.chimneyPositionMm
    if (chimney && (inHiddenRoom(chimney) || doc.props.some(prop => onFloor(prop)
      && prop.positionMm.x === chimney.x && prop.positionMm.y === chimney.y && !visibleOccupant(prop)))) {
      delete roof.chimneyPositionMm
      roof.hasChimney = false
    }
    return [{ ...building, roomIds, roof }]
  })
  const buildingIds = new Set(buildings.map(building => building.id))
  function visibleBuildingRef<T extends { buildingId?: Id }>(entity: T): T {
    if (!player || entity.buildingId === undefined || buildingIds.has(entity.buildingId)) return entity
    const filtered = { ...entity }
    delete filtered.buildingId
    return filtered
  }
  const rooms = (player ? publicRooms : floorRooms).map(visibleBuildingRef)
  const walls = doc.walls.filter(onFloor).flatMap(wall => {
    if (!player) return [wall]
    const roomIds = wall.roomIds.filter(id => publicRoomIds.has(id))
    if (wall.roomIds.length && !roomIds.length) return []
    const openings = wall.openings.filter(opening => !opening.secret || opening.revealed)
    return [visibleBuildingRef({ ...wall, roomIds, openings })]
  })

  const lights = doc.lights.filter(visibleOccupant)
  const terrainAreas = doc.terrainAreas.filter(visibleOnFloor)
  const paths = doc.paths.filter(visibleOnFloor)
  const notes = doc.notes.filter(visibleOnFloor)

  const masks = doc.privacyMasks.filter(onFloor)
  const publicRoomPolygons = publicRooms.map(room => polygon(room.polygonMm))
  let privacyMasks: ResolvedMaskPolygonV2[]
  if (player) {
    const subjects = masks.map(mask => polygon(mask.polygonMm))
    if (doc.privacyMasks.length) subjects.push(...hiddenRooms.map(room => polygon(room.polygonMm)))
    const [first, ...rest] = subjects
    let shapes = first ? polygonClipping.union(first, ...rest) : []
    if (shapes.length && publicRoomPolygons.length && masks.some(mask => mask.preservePublicRooms)) {
      shapes = polygonClipping.difference(shapes, ...publicRoomPolygons)
    }
    // Resolved geometry has view-local IDs, so neither hidden room IDs nor source mask IDs carry through.
    privacyMasks = resolvedMasks(shapes, floor.id, 'mask')
  } else {
    privacyMasks = gmMasks(masks, publicRoomPolygons)
  }

  const props = doc.props.filter(visibleOccupant).map(prop => {
    if (!player) return prop
    const maskedSightlines = prop.sightlineSegmentsMm !== undefined && privacyMasks.some(mask => pointInResolvedMask(mask, prop.positionMm))
    if (prop.extras === undefined && !maskedSightlines) return prop
    const filtered = { ...prop }
    delete filtered.extras
    if (maskedSightlines) delete filtered.sightlineSegmentsMm
    return filtered
  })

  const referencedAssets = new Set<Id | undefined>()
  if (player) {
    for (const room of rooms) referencedAssets.add(room.floorTextureAssetId)
    for (const area of terrainAreas) referencedAssets.add(area.textureAssetId)
    for (const prop of props) {
      referencedAssets.add(prop.textureAssetId)
      referencedAssets.add(prop.sideTextureAssetId)
      referencedAssets.add(prop.modelAssetId)
    }
    if (visibleFloor.underlay) referencedAssets.add(visibleFloor.underlay.assetId)
    else if (floor.underlay) referencedAssets.delete(floor.underlay.assetId)
  }
  const assets = player
    ? Object.fromEntries(Object.entries(doc.assets).filter(([id]) => referencedAssets.has(id)))
    : doc.assets

  function* visiblePoints() {
    if (visibleFloor.heightfield) {
      const { originMm, cols, rows, cellSizeMm } = visibleFloor.heightfield
      yield originMm
      yield { x: originMm.x + (cols - 1) * cellSizeMm, y: originMm.y + (rows - 1) * cellSizeMm }
    }
    if (visibleFloor.underlay) {
      const { x, y, width, height } = visibleFloor.underlay.boundsMm
      yield { x, y }
      yield { x: x + width, y: y + height }
    }
    for (const room of rooms) yield* room.polygonMm
    for (const wall of walls) yield* [wall.startMm, wall.endMm]
    for (const area of terrainAreas) yield* area.polygonMm
    for (const path of paths) yield* path.centerlineMm
    for (const mask of privacyMasks) yield* mask.outerMm
    for (const entity of [...props, ...lights, ...notes]) yield entity.positionMm
  }
  const boundsMm = floor.boundsMm.width > 0 && floor.boundsMm.height > 0
    ? visibleFloor.boundsMm
    : enclosingBounds(visiblePoints(), floor.boundsMm)

  function audienceEntities<T extends { layerId?: Id }>(entities: T[]): T[] {
    if (!player) return entities
    return entities.map(entity => {
      const visible = { ...entity }
      delete visible.layerId
      return visible
    })
  }

  const extensions = registry.filterDocumentExtensions(doc, audience, floor.id)
  return {
    ...(extensions !== undefined && { extensions }),
    ...(!player && doc.layers ? { layers: doc.layers } : {}),
    sourceId: doc.id,
    name: doc.name,
    packId: doc.packId,
    audience,
    environment: { ...doc.environment },
    floor: visibleFloor,
    boundsMm,
    buildings,
    rooms: audienceEntities(rooms),
    walls: audienceEntities(walls),
    terrainAreas: audienceEntities(terrainAreas),
    paths: audienceEntities(paths),
    props: audienceEntities(props),
    lights: audienceEntities(lights),
    privacyMasks,
    notes: audienceEntities(notes),
    assets,
  }
}
