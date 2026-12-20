import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import { resolveExtensionRegistry, type ExtensionOptions } from './extensions.js'
import { publicTokenFootprint, usesAuthoredTokenTransform } from './map-token.js'
import { resolveWorldRelations } from './relations/index.js'
import { getTacticalGrid } from './tactical-grid.js'
import type {
  Audience,
  BoundsMm,
  DerivedRelationRecordV2,
  Id,
  PointMm,
  PrivacyMaskV2,
  ResolvedMaskPolygonV2,
  RoofSpecV2,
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

function onRingBoundary(point: PointMm, ring: PointMm[]) {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return (b.x - a.x) * (point.y - a.y) === (b.y - a.y) * (point.x - a.x)
      && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x)
      && point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y)
  })
}

export function pointInResolvedMask(mask: ResolvedMaskPolygonV2, point: PointMm): boolean {
  return (pointInPolygonMm(point, mask.outerMm) || onRingBoundary(point, mask.outerMm))
    && !mask.holesMm.some(hole => pointInPolygonMm(point, hole))
}

function pointStrictlyInResolvedMask(mask: ResolvedMaskPolygonV2, point: PointMm): boolean {
  return pointInPolygonMm(point, mask.outerMm)
    && !mask.holesMm.some(hole => pointInPolygonMm(point, hole) || onRingBoundary(point, hole))
}

function allPointsStrictlyMasked(points: readonly PointMm[], masks: readonly ResolvedMaskPolygonV2[]): boolean {
  return points.length > 0 && points.every(pt => masks.some(mask => pointStrictlyInResolvedMask(mask, pt)))
}

function prunePlayerMaskedRelations(view: WorldViewV2): WorldViewV2 {
  const derived = view.derivedRelations
  if (!derived || !view.privacyMasks.length) return view

  const derivedPathRecordIds = new Set(
    derived.records
      .filter(record =>
        record.kind === 'path-water-bridge'
        || record.kind === 'path-water-jetty'
        || record.kind === 'path-slope-stairs')
      .map(record => record.entityId),
  )

  const strippedIds = new Set<Id>()
  const paths = view.paths.filter(path => {
    const isDerived = derivedPathRecordIds.has(path.id) || path.id.startsWith('derived:')
    if (isDerived && allPointsStrictlyMasked(path.centerlineMm, view.privacyMasks)) {
      strippedIds.add(path.id)
      return false
    }
    return true
  })

  const junctions = derived.junctions.filter(junction => {
    if (allPointsStrictlyMasked(junction.polygonMm, view.privacyMasks)) {
      strippedIds.add(junction.id)
      return false
    }
    return true
  })

  const visibleRoomIds = new Set(view.rooms.map(room => room.id))
  const visibleWallIds = new Set(view.walls.map(wall => wall.id))
  const visiblePathIds = new Set(paths.map(path => path.id))
  const visibleJunctionIds = new Set(junctions.map(junction => junction.id))

  const foundations = derived.foundations.filter(foundation => {
    if (!visibleRoomIds.has(foundation.roomId)) {
      strippedIds.add(foundation.id)
      return false
    }
    return true
  })
  const visibleFoundationIds = new Set(foundations.map(foundation => foundation.id))
  const fenceWallIds = derived.fenceWallIds.filter(id => visibleWallIds.has(id))

  const records = derived.records.filter(record => {
    if (strippedIds.has(record.entityId)) return false
    if (record.wallId !== undefined && record.mode !== 'suppressed' && !visibleWallIds.has(record.wallId)) return false
    if (record.kind === 'slope-foundation' && !visibleFoundationIds.has(record.entityId)) return false
    if (record.kind === 'path-path-junction' && !visibleJunctionIds.has(record.entityId)) return false
    if ((record.kind === 'path-water-bridge' || record.kind === 'path-water-jetty' || record.kind === 'path-slope-stairs')
      && !visiblePathIds.has(record.entityId)) return false
    if (record.kind === 'room-room-fusion' && record.wallId === undefined && !visibleRoomIds.has(record.entityId)) return false
    return true
  })

  const byEntityId: Record<Id, DerivedRelationRecordV2> = {}
  const specificity = (record: DerivedRelationRecordV2): number => {
    if (record.kind === 'room-room-fusion' && record.wallId !== undefined) return 4
    switch (record.kind) {
      case 'path-water-bridge':
      case 'path-water-jetty':
      case 'path-slope-stairs':
      case 'room-road-door':
      case 'path-wall-archway': return 4
      case 'slope-foundation':
      case 'path-path-junction': return 3
      case 'wall-low-fence': return 2
      default: return 1
    }
  }
  for (const record of records) {
    const id = record.entityId
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue
    const existing = Object.hasOwn(byEntityId, id) ? byEntityId[id] : undefined
    if (!existing || specificity(record) > specificity(existing)) {
      byEntityId[id] = record
    }
  }

  return {
    ...view,
    paths,
    derivedRelations: {
      records,
      byEntityId,
      fenceWallIds,
      junctions,
      foundations,
    },
  }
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
  if (floor.environmentPaint) {
    const paint = floor.environmentPaint.filter(s => !player || s.visibility === 'public')
    if (paint.length) visibleFloor.environmentPaint = paint.map(s => ({ ...s, pointsMm: s.pointsMm.map(p => ({ ...p })) }))
    else delete visibleFloor.environmentPaint
  }
  if (floor.nature) {
    const { grass, strokes } = floor.nature
    visibleFloor.nature = { ...floor.nature, grass: { ...grass },
      strokes: strokes.map(stroke => ({ ...stroke, pointsMm: stroke.pointsMm.map(point => ({ ...point })) })) }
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

  function visibleRoof(original: RoofSpecV2): RoofSpecV2 {
    const roof = { ...original }
    const chimney = roof.chimneyPositionMm
    if (chimney && (inHiddenRoom(chimney) || doc.props.some(prop => onFloor(prop)
      && prop.positionMm.x === chimney.x && prop.positionMm.y === chimney.y && !visibleOccupant(prop)))) {
      delete roof.chimneyPositionMm
      roof.hasChimney = false
    }
    return roof
  }
  const buildings = doc.buildings.filter(visibleOnFloor).flatMap(building => {
    if (!player) return [building]
    const roomIds = building.roomIds.filter(id => publicRoomIds.has(id))
    if (!roomIds.length) return []
    const reduced = roomIds.length !== building.roomIds.length
    const visibleRooms = publicRooms.filter(room => roomIds.includes(room.id))
    const firstVisible = reduced ? visibleRooms[0]?.frontage : undefined
    const visible = { ...building, roomIds, wallStyle: firstVisible?.wallStyle ?? building.wallStyle,
      roof: visibleRoof(firstVisible?.roof ?? building.roof) }
    if (reduced) {
      const packId = visibleRooms.every(room => room.packId === visibleRooms[0]?.packId) ? visibleRooms[0]?.packId : undefined
      if (packId === undefined) delete visible.packId
      else visible.packId = packId
    }
    return [visible]
  })
  const buildingIds = new Set(buildings.map(building => building.id))
  function visibleBuildingRef<T extends { buildingId?: Id }>(entity: T): T {
    if (!player || entity.buildingId === undefined || buildingIds.has(entity.buildingId)) return entity
    const filtered = { ...entity }
    delete filtered.buildingId
    return filtered
  }
  const rooms = (player ? publicRooms : floorRooms).map(room => {
    const visible = visibleBuildingRef(room)
    return player && visible.frontage?.roof.chimneyPositionMm
      ? { ...visible, frontage: { ...visible.frontage, roof: visibleRoof(visible.frontage.roof) } } : visible
  })
  const walls = doc.walls.filter(onFloor).flatMap(wall => {
    if (!player) return [wall]
    const roomIds = wall.roomIds.filter(id => publicRoomIds.has(id))
    if (wall.roomIds.length && !roomIds.length) return []
    const openings = wall.openings
      .filter(opening => !opening.secret || opening.revealed)
      .map(opening => {
        if (opening.gmNote === undefined) return opening
        const filtered = { ...opening }
        delete filtered.gmNote
        return filtered
      })
    const exposed = roomIds.length === 1 && wall.roomIds.length > 1
      ? publicRooms.find(room => room.id === roomIds[0]) : undefined
    const visible = { ...wall, roomIds, openings, style: exposed?.frontage?.wallStyle ?? wall.style }
    if (exposed) {
      if (exposed.packId === undefined) delete visible.packId
      else visible.packId = exposed.packId
    }
    return [visibleBuildingRef(visible)]
  })

  const paths = doc.paths.filter(visibleOnFloor)

  const masks = doc.privacyMasks.filter(onFloor)
  const publicRoomPolygons = publicRooms.map(room => polygon(room.polygonMm))
  let privacyMasks: ResolvedMaskPolygonV2[]
  if (player) {
    const subjects = masks.map(mask => polygon(mask.polygonMm))
    if (masks.length || visibleFloor.underlay) subjects.push(...hiddenRooms.map(room => polygon(room.polygonMm)))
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

  // A fully covered bed must not cut a hole in the player's terrain or publish its texture.
  // Keep partially exposed polygons intact. Clipping them here would turn the mask edge into a bank.
  const hasExposedArea = player && privacyMasks.length ? createUnmaskedAreaTest(privacyMasks) : undefined
  const terrainAreas = doc.terrainAreas.filter(area => visibleOnFloor(area) && (!hasExposedArea
    || area.polygonMm.some(p => !privacyMasks.some(mask => pointInResolvedMask(mask, p)))
    || hasExposedArea(area.polygonMm)))

  // Filter anchors before collecting media and before building any 3D, UVTT or player statistics.
  // A shared threshold on the outline of a preserved public room belongs to the open area.
  const exposed = (entity: Parameters<typeof visibleOccupant>[0]) => visibleOccupant(entity) && (!player ||
    !privacyMasks.some(mask => pointInResolvedMask(mask, entity.positionMm)
      && !mask.holesMm.some(hole => onRingBoundary(entity.positionMm, hole))))
  const lights = doc.lights.filter(exposed)
  const notes = doc.notes.filter(exposed)
  const props = doc.props.filter(exposed).map(prop => {
    if (!player) return prop
    const maskedSightlines = prop.sightlineSegmentsMm !== undefined && privacyMasks.some(mask => pointInResolvedMask(mask, prop.positionMm))
    if (prop.extras === undefined && !maskedSightlines && !prop.token) return prop
    const filtered = { ...prop }
    delete filtered.extras
    if (prop.token) {
      filtered.token = { footprint: publicTokenFootprint(prop.token.footprint) }
      if (usesAuthoredTokenTransform(prop.token)) filtered.token.authoredScaleAndAnchor = true
    }
    if (maskedSightlines) delete filtered.sightlineSegmentsMm
    return filtered
  })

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
  const preView: WorldViewV2 = {
    ...(extensions !== undefined && { extensions }),
    ...(!player && doc.layers ? { layers: doc.layers } : {}),
    ...(doc.relations && { relations: { ...doc.relations } }),
    sourceId: doc.id,
    name: doc.name,
    packId: doc.packId,
    audience,
    ...(doc.grid && { grid: getTacticalGrid(doc) }),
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
    assets: doc.assets,
  }

  // Run spatial relations strictly AFTER audience filtering so hidden GM entities never affect player views.
  let view = doc.relations?.enabled ? resolveWorldRelations(preView) : preView
  if (player && view.privacyMasks.length && view.derivedRelations) {
    view = prunePlayerMaskedRelations(view)
  }

  // Collect embedded assets AFTER relations & privacy-mask pruning so visible derived assets are included
  // while assets referenced solely by hidden GM entities or masked derived geometry never leak.
  if (player) {
    const referencedAssets = new Set<Id | undefined>()
    const addSurfaceRef = (ref: { source: 'pack' } | { source: 'embedded'; assetId: Id } | null | undefined) => {
      if (ref?.source === 'embedded') referencedAssets.add(ref.assetId)
    }
    for (const building of view.buildings) addSurfaceRef(building.roof.surfaceAssetRef)
    for (const room of view.rooms) {
      referencedAssets.add(room.floorTextureAssetId)
      addSurfaceRef(room.surfaceAssetRef)
      addSurfaceRef(room.frontage?.roof.surfaceAssetRef)
    }
    for (const wall of view.walls) {
      addSurfaceRef(wall.surfaceAssetRef)
      for (const opening of wall.openings) {
        if (opening.assetRef?.source === 'embedded') {
          referencedAssets.add(opening.assetRef.modelAssetId)
          referencedAssets.add(opening.assetRef.textureAssetId)
        }
      }
    }
    for (const area of view.terrainAreas) {
      referencedAssets.add(area.textureAssetId)
      addSurfaceRef(area.surfaceAssetRef)
    }
    for (const path of view.paths) addSurfaceRef(path.surfaceAssetRef)
    if (view.derivedRelations) {
      for (const junction of view.derivedRelations.junctions) addSurfaceRef(junction.surfaceAssetRef)
    }
    for (const prop of view.props) {
      referencedAssets.add(prop.textureAssetId)
      referencedAssets.add(prop.sideTextureAssetId)
      referencedAssets.add(prop.modelAssetId)
    }
    if (visibleFloor.underlay) referencedAssets.add(visibleFloor.underlay.assetId)
    else if (floor.underlay) referencedAssets.delete(floor.underlay.assetId)

    view = {
      ...view,
      assets: Object.fromEntries(Object.entries(doc.assets).filter(([id]) => referencedAssets.has(id))),
    }
  }

  return view
}

/** Call only with audience-filtered views, including each visible stacked floor. */
export function collectViewPackIds(views: readonly WorldViewV2[]): string[] {
  const ids = new Set<string>()
  for (const view of views) {
    ids.add(view.packId)
    for (const entities of [view.buildings, view.rooms, view.walls, view.terrainAreas, view.paths, view.props]) {
      for (const entity of entities) if (entity.packId) ids.add(entity.packId)
    }
    for (const wall of view.walls) {
      for (const opening of wall.openings) if (opening.packId) ids.add(opening.packId)
    }
    if (view.derivedRelations) {
      for (const junction of view.derivedRelations.junctions) if (junction.packId) ids.add(junction.packId)
      for (const foundation of view.derivedRelations.foundations) if (foundation.packId) ids.add(foundation.packId)
    }
  }
  return [...ids]
}
