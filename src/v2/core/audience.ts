import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import { readBuildingRoomOverrides, type BuildingRoomOverridesV2 } from './building-attributes.js'
import { layoutBuildingDetails } from './building-layout.js'
import { resolveExtensionRegistry, type ExtensionOptions } from './extensions.js'
import { publicTokenFootprint, usesAuthoredTokenTransform } from './map-token.js'
import { mapLabelAnchor } from './map-labels.js'
import { buildRecordsByEntityId, resolveWorldRelations } from './relations/index.js'
import { getTacticalGrid } from './tactical-grid.js'
import type {
  Audience,
  BoundsMm,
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

/** Split at every edge, including concave notches and holes, then classify each open interval. */
function maskedSpan(a: PointMm, b: PointMm, rings: PointMm[][], masked: (p: PointMm) => boolean, entire: boolean) {
  const dx = b.x - a.x, dy = b.y - a.y
  const cuts = [0, 1]
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const c = ring[i], d = ring[(i + 1) % ring.length]
    const ex = d.x - c.x, ey = d.y - c.y
    const determinant = dx * ey - dy * ex
    if (!determinant) continue
    const cx = c.x - a.x, cy = c.y - a.y
    const t = (cx * ey - cy * ex) / determinant
    const u = (cx * dy - cy * dx) / determinant
    if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t)
  }
  cuts.sort((u, v) => u - v)
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i] - cuts[i - 1] < 1e-10) continue
    const t = (cuts[i] + cuts[i - 1]) / 2
    if (masked({ x: a.x + dx * t, y: a.y + dy * t }) !== entire) return !entire
  }
  return entire
}

export function prunePlayerMaskedRelations(view: WorldViewV2): WorldViewV2 {
  const derived = view.derivedRelations
  if (!view.privacyMasks.length) return view
  // Keep authored doors in the relation solver so their removal cannot trigger a replacement.
  // Strip both authored and derived apertures before layouts, assets and sightlines use the walls.
  const strippedIds = new Set<Id>()
  const rings = view.privacyMasks.flatMap(mask => [mask.outerMm, ...mask.holesMm])
  const masked = (point: PointMm) => view.privacyMasks.some(mask => pointStrictlyInResolvedMask(mask, point))
  const walls = view.walls.map(wall => {
    if (!wall.openings.length) return wall
    const dx = wall.endMm.x - wall.startMm.x, dy = wall.endMm.y - wall.startMm.y
    const length = Math.hypot(dx, dy)
    const at = (d: number) => ({ x: wall.startMm.x + dx * d / length, y: wall.startMm.y + dy * d / length })
    const openings = wall.openings.filter(opening => {
      const half = opening.widthMm / 2
      const a = at(opening.centerOffsetMm - half), b = at(opening.centerOffsetMm + half)
      if (!maskedSpan(a, b, rings, masked, true)) return true
      strippedIds.add(opening.id)
      return false
    })
    return openings.length === wall.openings.length ? wall : { ...wall, openings }
  })
  if (!derived) return strippedIds.size ? { ...view, walls } : view

  const derivedPathRecordIds = new Set(
    derived.records
      .filter(record =>
        record.kind === 'path-water-bridge'
        || record.kind === 'path-water-jetty'
        || record.kind === 'path-slope-stairs')
      .map(record => record.entityId),
  )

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

  return {
    ...view,
    walls,
    paths,
    derivedRelations: {
      ...derived,
      records,
      byEntityId: buildRecordsByEntityId(records),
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
  if (player) delete visibleFloor.terrainLandforms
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
  const privatePoint = (floorId: Id, point: PointMm) => privateRooms.some(room => room.floorId === floorId && pointInPolygonMm(point, room.polygonMm))
    || doc.privacyMasks.some(mask => mask.floorId === floorId && pointInPolygonMm(point, mask.polygonMm)
      && (!mask.preservePublicRooms || !doc.rooms.some(room => room.floorId === floorId && room.visibility === 'public'
        && pointInPolygonMm(point, room.polygonMm))))
  const hiddenStorey = (room: WorldDocumentV2['rooms'][number]) => {
    if (room.visibility !== 'public') return true
    const blockers = [...privateRooms.filter(other => other.floorId === room.floorId).map(other => polygon(other.polygonMm)),
      ...doc.privacyMasks.filter(mask => mask.floorId === room.floorId && !mask.preservePublicRooms).map(mask => polygon(mask.polygonMm))]
    return blockers.length > 0 && polygonClipping.difference(polygon(room.polygonMm), ...blockers).length === 0
  }
  const privateOpeningIds = new Set<Id>()
  // The solver only needs to know that a source wall already has an entrance.
  // No hidden opening, position or reservation is attached to the public view.
  const reservedDoorWalls = new Set<Id>()
  if (player) for (const wall of doc.walls.filter(onFloor)) for (const item of wall.openings) {
    if (item.secret && item.kind === 'door') reservedDoorWalls.add(wall.id)
    const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
    const t = item.centerOffsetMm / length
    const position = { x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * t, y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * t }
    if ((item.secret && !item.revealed) || (wall.roomIds.length && wall.roomIds.every(id => privateRoomIds.has(id)))
      || privatePoint(wall.floorId, position)) privateOpeningIds.add(item.id)
  }
  const visibleOccupant = (entity: { floorId: Id; visibility: string; roomId?: Id; positionMm: PointMm }) =>
    visibleOnFloor(entity) && (!player || ((entity.roomId === undefined || !privateRoomIds.has(entity.roomId))
      && !inHiddenRoom(entity.positionMm)))

  function visibleRoof(original: RoofSpecV2): RoofSpecV2 {
    const roof = { ...original }
    const chimney = roof.chimneyPositionMm
    if (chimney && (privatePoint(visibleFloor.id, chimney) || doc.props.some(prop => onFloor(prop)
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
    if (building.profile) {
      const profile = { ...building.profile }
      delete profile.faceOverrides
      delete profile.attachmentOverrides
      delete profile.roomOverrides
      const roomOverrides: Record<Id, BuildingRoomOverridesV2> = {}
      for (const [index, id] of roomIds.entries()) {
        const overrides = readBuildingRoomOverrides(building, id)
        if (!overrides) continue
        const room = publicRooms.find(item => item.id === id)!
        const attachments = overrides.attachmentOverrides?.flatMap((item, i) => {
          const openingSlot = /^auto:(?:door-lantern:(?:\d+):|flowerbox:(?:\d+):window-)(.+)$/.exec(item.id)
          if (openingSlot && privateOpeningIds.has(openingSlot[1])) return []
          const automatic = item.id.startsWith('auto:')
          const edge = item.edgeIndex
          const a = edge === undefined ? undefined : room.polygonMm[edge]
          const b = edge === undefined ? undefined : room.polygonMm[(edge + 1) % room.polygonMm.length]
          const ratio = item.alongRatio ?? 0.5
          const position = item.positionMm ?? (a && b ? { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio } : undefined)
          if (position && privatePoint(room.floorId, position)) return automatic && !openingSlot
            ? [{ id: item.id, kind: item.kind, deleted: true }] : []
          return [automatic ? item : { ...item, id: `attachment:${i}` }]
        })
        const projected = { ...overrides, ...(attachments && { attachmentOverrides: attachments }) }
        if (index === 0) {
          if (projected.faceOverrides) profile.faceOverrides = projected.faceOverrides
          if (projected.attachmentOverrides) profile.attachmentOverrides = projected.attachmentOverrides
          delete projected.faceOverrides
          delete projected.attachmentOverrides
          if (Object.keys(projected).length) roomOverrides[id] = projected
        }
        else roomOverrides[id] = projected
      }
      if (Object.keys(roomOverrides).length) profile.roomOverrides = roomOverrides
      visible.profile = profile
    }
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
    if (!player) return visible
    const section = visible.storeySection
    const above = section && !section.hasRoof ? doc.rooms.find(item => item.storeySection?.sourceRoomId === (section.sourceRoomId ?? room.id)
      && item.storeySection?.storeyNumber === section.storeyNumber + section.storeys) : undefined
    const covered = above && hiddenStorey(above)
    return { ...visible, ...(section && { storeySection: { ...section, sourceRoomId: undefined, hasRoof: section.hasRoof || Boolean(covered) } }),
      ...(visible.frontage?.roof.chimneyPositionMm && { frontage: { ...visible.frontage, roof: visibleRoof(visible.frontage.roof) } }) }
  })
  const walls = doc.walls.filter(onFloor).flatMap(wall => {
    if (!player) return [wall]
    const roomIds = wall.roomIds.filter(id => publicRoomIds.has(id))
    if (wall.roomIds.length && !roomIds.length) return []
    const openings = wall.openings
      .filter(opening => !opening.secret || opening.revealed)
      .map(opening => {
        if (opening.gmNote === undefined && opening.pinnedSource === undefined) return opening
        const filtered = { ...opening }
        delete filtered.gmNote
        delete filtered.pinnedSource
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

  const paths = doc.paths.filter(path => {
    if (!visibleOnFloor(path)) return false
    const link = path.stairConnection
    if (!player || !link) return true
    const from = doc.rooms.find(room => room.id === link.fromRoomId), to = doc.rooms.find(room => room.id === link.toRoomId)
    if (from?.visibility !== 'public' || to?.visibility !== 'public') return false
    const levels = new Set([from.floorId, to.floorId])
    const rings = [...doc.privacyMasks, ...doc.rooms].filter(entity => levels.has(entity.floorId)).map(entity => entity.polygonMm)
    const blocked = (point: PointMm) => privatePoint(from.floorId, point) || privatePoint(to.floorId, point)
    return path.centerlineMm.every((point, i) => !blocked(point)
      && (!i || !maskedSpan(path.centerlineMm[i - 1], point, rings, blocked, false)))
  })
    .map(path => player && path.stairConnection ? { ...path, stairConnection: undefined } : path)

  const masks = doc.privacyMasks.filter(onFloor)
  const publicRoomPolygons = publicRooms.map(room => polygon(room.polygonMm))
  let privacyMasks: ResolvedMaskPolygonV2[]
  if (player) {
    const subjects = masks.map(mask => polygon(mask.polygonMm))
    if (masks.length || visibleFloor.underlay) subjects.push(...hiddenRooms.map(room => polygon(room.polygonMm)))
    const [first, ...rest] = subjects
    let shapes = first ? polygonClipping.union(first, ...rest) : []
    const preserve = masks.filter(mask => mask.preservePublicRooms).map(mask => polygon(mask.polygonMm))
    if (shapes.length && publicRoomPolygons.length && preserve.length) {
      // A room-preserving mask only opens the public parts of its own extent.
      // Overlapping masks still honour a locally preserved public threshold.
      const clear = polygonClipping.intersection(polygonClipping.union(preserve[0], ...preserve.slice(1)),
        polygonClipping.union(publicRoomPolygons[0], ...publicRoomPolygons.slice(1)))
      if (clear.length) shapes = polygonClipping.difference(shapes, clear)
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
  // Preserve the frozen GM array for the editor's spatial index when every
  // prop belongs to this floor and none require a projected shape.
  const props = !player && Object.isFrozen(doc.props) && doc.props.every(prop => onFloor(prop) && !prop.pinnedGrowth)
    ? doc.props : doc.props.filter(exposed).map(source => {
    const prop = source.pinnedGrowth ? { ...source, growth: source.pinnedGrowth } : source
    if (!player) return prop
    const maskedSightlines = prop.sightlineSegmentsMm !== undefined && privacyMasks.some(mask => pointInResolvedMask(mask, prop.positionMm))
    if (prop.extras === undefined && !maskedSightlines && !prop.token && !prop.mountSource) return prop
    const filtered = { ...prop }
    delete filtered.extras
    delete filtered.mountSource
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

  // Never publish a masked sign through a street reference, a detached offset or a search result.
  if (player) {
    const hidden = (point: PointMm) => inHiddenRoom(point) || privacyMasks.some(mask => pointInResolvedMask(mask, point))
    const covered = (place: Parameters<typeof mapLabelAnchor>[0]) =>
      hidden(mapLabelAnchor(place, false)) || (!!place.mapLabel?.offsetMm && hidden(mapLabelAnchor(place)))
    for (const place of [...preView.paths, ...preView.terrainAreas]) {
      if (place.mapLabel && covered(place)) delete place.mapLabel
    }
    const streets = new Set(preView.paths.filter(path => path.kind === 'road' && path.mapLabel).map(path => path.id))
    const hiddenBuildingRooms = new Set(doc.buildings.filter(building => onFloor(building) && building.visibility !== 'public')
      .flatMap(building => building.roomIds))
    for (const room of preView.rooms) {
      if (!room.mapLabel && !room.address) continue
      if (hiddenBuildingRooms.has(room.id) || covered(room)) {
        delete room.mapLabel
        delete room.address
      } else if (room.address && !streets.has(room.address.streetId)) delete room.address
    }
  }

  // Run spatial relations strictly AFTER audience filtering so hidden GM entities never affect player views.
  let view = resolveWorldRelations(preView, reservedDoorWalls.size ? reservedDoorWalls : undefined)
  if (player && !view.derivedRelations && view.privacyMasks.length) {
    view = prunePlayerMaskedRelations(view)
  }

  // Collect embedded assets AFTER relations & privacy-mask pruning so visible derived assets are included
  // while assets referenced solely by hidden GM entities or masked derived geometry never leak.
  if (player) {
    const buildings = view.buildings.map(building => {
      if (!building.profile) return building
      const profile = { ...building.profile }
      const roomOverrides = { ...profile.roomOverrides }
      for (const [index, id] of building.roomIds.entries()) {
        const room = view.rooms.find(item => item.id === id)
        const overrides = index === 0 ? profile : roomOverrides[id]
        if (!room || !overrides?.attachmentOverrides?.some(item => item.id.startsWith('auto:'))) continue
        const unaltered = { ...building, profile: { ...building.profile, attachmentOverrides: undefined,
          roomOverrides: { ...roomOverrides, [id]: { ...roomOverrides[id], attachmentOverrides: [] } } } }
        const slots = new Set(layoutBuildingDetails(view, room, unaltered).attachments.map(item => item.id))
        const attachmentOverrides = overrides.attachmentOverrides.filter(item => !item.id.startsWith('auto:') || slots.has(item.id))
        if (index === 0) profile.attachmentOverrides = attachmentOverrides
        else roomOverrides[id] = { ...overrides, attachmentOverrides }
      }
      if (profile.roomOverrides) profile.roomOverrides = roomOverrides
      return { ...building, profile }
    })
    view = { ...view, buildings }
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

    function withoutPinnedKeys<T extends { pinnedRelationKeys?: string[]; pinnedSource?: unknown }>(entity: T): T {
      if (entity.pinnedRelationKeys === undefined && entity.pinnedSource === undefined) return entity
      const cleaned = { ...entity }
      delete cleaned.pinnedRelationKeys
      delete cleaned.pinnedSource
      return cleaned
    }
    view = {
      ...view, walls: view.walls.map(withoutPinnedKeys), paths: view.paths.map(withoutPinnedKeys),
      rooms: view.rooms.map(withoutGroup),
      terrainAreas: view.terrainAreas.map(withoutGroup),
      props: view.props.map(withoutGroup),
      assets: Object.fromEntries(Object.entries(doc.assets).filter(([id]) => referencedAssets.has(id))),
    }
  }

  return view
}

function withoutGroup<T extends { bakedJoinGroup?: Id; bakedWaterGroup?: Id }>(entity: T): T {
  if (!entity.bakedJoinGroup && !entity.bakedWaterGroup) return entity
  const copy = { ...entity }
  delete copy.bakedJoinGroup
  delete copy.bakedWaterGroup
  return copy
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
      for (const pier of view.derivedRelations.waterfronts ?? []) if (pier.packId) ids.add(pier.packId)
      for (const fall of view.derivedRelations.falls ?? []) if (fall.packId) ids.add(fall.packId)
    }
  }
  return [...ids]
}
