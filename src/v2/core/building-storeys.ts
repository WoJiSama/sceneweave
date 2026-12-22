import polygonClipping from 'polygon-clipping'
import { boundsOfPointsMm, ringsOverlap } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { MAX_STOREY_HEIGHT_MM, MIN_STOREY_HEIGHT_MM, resolveBuildingProfile, type BuildingStoreys } from './building-attributes.js'
import { roundPointMm } from './drawing.js'
import { expandedBoundsMm } from './floor-bounds.js'
import { getTokenFootprintMm } from './map-token.js'
import { getTacticalGrid } from './tactical-grid.js'
import { addRoomWithSharedWalls, createWorldIdAllocator, DEFAULT_WALL_THICKNESS_MM } from './topology.js'
import type { FloorV2, Id, PathV2, PointMm, RoomV2, WorldDocumentV2 } from './world.js'

export interface PromoteStoreyResult {
  doc: WorldDocumentV2
  floorId: Id
  roomId: Id
  stairPathId?: Id
}

function clippingRing(points: readonly PointMm[]): [number, number][] {
  return points.map(point => [point.x, point.y])
}

/** Choose a clear flight footprint and enough space to enter both ends. */
function stairPlacement(doc: WorldDocumentV2, lower: RoomV2, upper: RoomV2) {
  const lowerRing = [clippingRing(lower.polygonMm)]
  const upperRing = [clippingRing(upper.polygonMm)]
  const common = polygonClipping.intersection(lowerRing, upperRing)
  if (!common.length) return
  const grid = getTacticalGrid(doc)
  const obstacles = doc.props.filter(prop => prop.floorId === lower.floorId || prop.floorId === upper.floorId).map(prop => {
    const size = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    return { positionMm: prop.positionMm, radius: Math.hypot(size.width, size.depth) * (prop.scale ?? 1) / 2 }
  })
  const wallRadius = doc.walls.reduce((radius, wall) => wall.roomIds.includes(lower.id) || wall.roomIds.includes(upper.id)
    ? Math.max(radius, Math.ceil(wall.thicknessMm / 2)) : radius, DEFAULT_WALL_THICKNESS_MM / 2)
  const obstaclesWalls = doc.walls.filter(wall => wall.blocksMovement && (wall.floorId === lower.floorId || wall.floorId === upper.floorId)
    && !wall.roomIds.includes(lower.id) && !wall.roomIds.includes(upper.id)).flatMap(wall => {
    const a = wall.startMm, b = wall.endMm
    const radius = (wall.thicknessMm / 2) / Math.hypot(b.x - a.x, b.y - a.y)
    const dx = (b.y - a.y) * radius, dy = (a.x - b.x) * radius
    const footprint = clippingRing([{ x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy },
      { x: b.x - dx, y: b.y - dy }, { x: a.x - dx, y: a.y - dy }])
    return polygonClipping.intersection([footprint], common)
  })

  const bounds = boundsOfPointsMm(common.flatMap(([outer]) => outer.map(([x, y]) => ({ x, y }))))!
  const longerX = bounds.width >= bounds.height
  const wallAngles = lower.polygonMm.map((a, i) => {
    const b = lower.polygonMm[(i + 1) % lower.polygonMm.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    return { angle: (Math.atan2(b.y - a.y, b.x - a.x) + 2 * Math.PI) % Math.PI, length }
  }).sort((a, b) => b.length - a.length)
  const angles = longerX ? [0, Math.PI / 2] : [Math.PI / 2, 0]
  for (const { angle } of wallAngles) {
    if (angles.length === 12) break
    if (angles.every(other => Math.abs(Math.sin(other - angle)) > 0.03)) angles.push(angle)
  }
  const samples = [0.5, 0.35, 0.65, 0.20, 0.80, 0.1, 0.9]
  for (const [length, width] of [[3200, 900], [2400, 800], [1600, 700], [950, 600], [650, 500]]) {
    for (const xf of samples) for (const yf of samples) {
      const x = bounds.x + xf * bounds.width
      const y = bounds.y + yf * bounds.height
      for (const angle of angles) {
        const cos = Math.cos(angle), sin = Math.sin(angle)
        const local = (u: number, v: number) => roundPointMm({ x: x + u * cos - v * sin, y: y + u * sin + v * cos })
        const clearance = width / 2 + wallRadius
        const landing = length / 2 + Math.max(160, width / 2) + wallRadius
        if (obstacles.some(prop => {
          const dx = prop.positionMm.x - x, dy = prop.positionMm.y - y
          const { radius } = prop
          return Math.abs(dx * cos + dy * sin) < landing + radius
            && Math.abs(-dx * sin + dy * cos) < clearance + radius
        })) continue
        const corridor = [local(-landing, -clearance), local(landing, -clearance),
          local(landing, clearance), local(-landing, clearance)]
        const footprint = [clippingRing(corridor)]
        if (polygonClipping.difference(footprint, common).length
          || obstaclesWalls.some(wall => polygonClipping.intersection(wall, footprint).length)) continue
        return { centerlineMm: [local(-length / 2, 0), local(length / 2, 0)], widthMm: width }
      }
    }
  }
}

function makeStair(doc: WorldDocumentV2, lower: RoomV2, upper: RoomV2, id: Id): PathV2 | null {
  const authored = doc.paths.find(path => !path.stairConnection && path.kind === 'stairs' && path.floorId === lower.floorId
    && (path.fromElevationMm ?? path.elevationMm) === lower.elevationMm && path.toElevationMm === upper.elevationMm
    && pointInPolygonMm(path.centerlineMm[0], lower.polygonMm) && pointInPolygonMm(path.centerlineMm.at(-1)!, upper.polygonMm))
  const visibility = lower.visibility === 'gm' || upper.visibility === 'gm' ? 'gm' : 'public'
  const stairConnection = { fromRoomId: lower.id, toRoomId: upper.id }
  if (authored) return { ...authored, fromElevationMm: lower.elevationMm, stairConnection,
    visibility: authored.visibility === 'gm' ? 'gm' : visibility }
  const placement = stairPlacement(doc, lower, upper)
  if (!placement) return null
  return {
    id, floorId: lower.floorId, layerId: lower.layerId, packId: lower.packId, kind: 'stairs', ...placement,
    elevationMm: lower.elevationMm, fromElevationMm: lower.elevationMm, toElevationMm: upper.elevationMm,
    stairConnection, railing: true, material: 'wood-floor', visibility,
  }
}

export function applyPromoteStoreyToInteriorFloor(
  doc: WorldDocumentV2, roomId: Id, storeyNumber: number, reservedIds?: ReadonlySet<Id>,
): PromoteStoreyResult | null {
  if (!Number.isInteger(storeyNumber) || storeyNumber < 2 || storeyNumber > 6) return null
  const room = doc.rooms.find(item => item.id === roomId)
  if (!room || (room.storeySection && room.storeySection.storeyNumber !== 1)) return null
  const sourceFloor = doc.floors.find(floor => floor.id === room.floorId)
  if (!sourceFloor) return null
  const building = doc.buildings.find(item => item.id === room.buildingId)
  const totalStoreys = room.frontage?.storeys ?? building?.profile?.storeys ?? 1
  const converted = doc.rooms.filter(item => item.storeySection?.sourceRoomId === roomId)
  if (storeyNumber > totalStoreys || converted.some(item => item.storeySection?.storeyNumber === storeyNumber)) return null

  const profile = resolveBuildingProfile(building, room)
  const enclosingWalls = doc.walls.filter(wall => wall.roomIds.includes(roomId))
  const wallHeightMm = Math.max(0, ...enclosingWalls.map(wall => wall.elevationMm + wall.heightMm - room.elevationMm))
  const heightMm = room.storeySection?.heightMm ?? building?.profile?.storeyHeightMm
    ?? (wallHeightMm >= MIN_STOREY_HEIGHT_MM && wallHeightMm <= MAX_STOREY_HEIGHT_MM ? wallHeightMm : profile.storeyHeightMm)
  const targetElevationMm = room.elevationMm + (storeyNumber - 1) * heightMm
  if (!Number.isSafeInteger(targetElevationMm)) return null

  const allocate = createWorldIdAllocator(doc, reservedIds)
  let floor = doc.floors.find(item => item.elevationMm === targetElevationMm)
  let floors = doc.floors
  if (!floor) {
    const wantedIndex = sourceFloor.index + storeyNumber - 1
    const usedIndices = new Set(floors.map(item => item.index))
    let index = wantedIndex
    while (usedIndices.has(index)) index++
    floor = { id: allocate('floor'), name: `${storeyNumber}F`, index, elevationMm: targetElevationMm,
      terrainDomain: 'none', boundsMm: { ...sourceFloor.boundsMm },
      ...(sourceFloor.visibility === 'gm' && { visibility: 'gm' }) } satisfies FloorV2
    floors = [...floors, floor]
  }
  const floorId = floor.id
  if (doc.rooms.some(item => item.floorId === floorId && ringsOverlap(room.polygonMm, item.polygonMm))) return null
  const boundsMm = expandedBoundsMm(floor.boundsMm, room.polygonMm)
  if (boundsMm !== floor.boundsMm) floors = floors.map(item => item.id === floorId ? { ...item, boundsMm } : item)

  const referenceWall = enclosingWalls.find(wall => wall.roomIds.length === 1)
  const covered = doc.privacyMasks.some(mask => mask.floorId === room.floorId && !mask.preservePublicRooms
    && ringsOverlap(room.polygonMm, mask.polygonMm))
  const created = addRoomWithSharedWalls({ ...doc, floors }, {
    floorId, polygonMm: room.polygonMm, name: `${room.name} (${storeyNumber}F)`, purpose: room.purpose,
    floorMaterial: room.floorMaterial, floorTextureAssetId: room.floorTextureAssetId,
    elevationMm: targetElevationMm, visibility: covered ? 'gm' : room.visibility, layerId: room.layerId, packId: room.packId,
    wallStyle: room.frontage?.wallStyle ?? building?.wallStyle ?? referenceWall?.style,
    wallThicknessMm: referenceWall?.thicknessMm, wallHeightMm: heightMm,
  }, reservedIds)

  const upperRoom = created.doc.rooms.find(item => item.id === created.roomId)!
  const roof = room.frontage?.roof ?? building?.roof
  const upper = { ...upperRoom, footprintKind: room.footprintKind, tower: room.tower, frontage: room.frontage,
    surfaceAssetRef: room.surfaceAssetRef }
  const ordered = [room, ...converted, upper].sort((a, b) => (a.id === upper.id ? storeyNumber : a.storeySection?.storeyNumber ?? 1)
    - (b.id === upper.id ? storeyNumber : b.storeySection?.storeyNumber ?? 1))
  const numberOf = (item: RoomV2) => item.id === upper.id ? storeyNumber : item.storeySection?.storeyNumber ?? 1
  const sections = new Map(ordered.map((item, index) => {
    const next = ordered[index + 1]
    return [item.id, { ...item, storeySection: {
      ...(index > 0 && { sourceRoomId: roomId }), storeyNumber: numberOf(item) as BuildingStoreys,
      storeys: ((next ? numberOf(next) : totalStoreys + 1) - numberOf(item)) as BuildingStoreys,
      heightMm, hasRoof: next === undefined,
    } }]
  }))

  const rooms = created.doc.rooms.map(item => sections.get(item.id) ?? item)
  const buildings = created.doc.buildings.map(item => {
    if (item.id !== created.buildingId || item.roomIds.length !== 1) return item
    const upperProfile = { ...profile }
    delete upperProfile.roomOverrides
    return { ...item, ...(roof && { roof }), ...(building?.facade && { facade: building.facade }),
      profile: { ...upperProfile, storeys: sections.get(upper.id)!.storeySection.storeys } }
  })
  const newIndex = ordered.findIndex(item => item.id === upper.id)
  const lower = ordered[newIndex - 1]
  const next = ordered[newIndex + 1]
  const priorFlight = next && doc.paths.find(path => path.stairConnection?.fromRoomId === lower.id && path.stairConnection.toRoomId === next.id)
  const pathIds = createWorldIdAllocator(created.doc, reservedIds)
  const stair = makeStair(created.doc, lower, upper, priorFlight?.id ?? pathIds('path'))
  if (!stair) return null
  const onward = next && makeStair(created.doc, upper, next, pathIds('path'))
  if (next && !onward) return null
  const previous = created.doc.paths.filter(path => path.id !== stair.id && path.id !== onward?.id && path.id !== priorFlight?.id)

  return { doc: { ...created.doc, rooms, buildings, paths: [...previous, stair, ...(onward ? [onward] : [])] },
    floorId, roomId: upper.id, stairPathId: stair.id }
}
