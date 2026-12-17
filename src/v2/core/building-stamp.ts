import { ringsOverlap, wallsConflict } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import {
  addRoomWithSharedWalls, clampOpeningOnWall, createWorldIdAllocator, DEFAULT_WALL_HEIGHT_MM, DEFAULT_WALL_THICKNESS_MM,
  type AddRoomInput,
} from './topology.js'
import type { BuildingV2, FrontageV2, Id, OpeningV2, PointMm, RoofSpecV2, WorldDocumentV2 } from './world.js'

/** Door and window distances run from polygonMm[edgeIndex] towards the next vertex. */
export interface BuildingStamp {
  room: AddRoomInput
  roof: RoofSpecV2
  facade?: BuildingV2['facade']
  frontage?: Omit<FrontageV2, 'roof' | 'wallStyle'>
  openings: (Pick<OpeningV2, 'kind' | 'centerOffsetMm' | 'widthMm' | 'sillMm' | 'heightMm'> & { edgeIndex: number })[]
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

/** Only explicit row units in this very batch may share an entire closed side wall. */
export function insertBuildingStamp(
  before: WorldDocumentV2, stamp: BuildingStamp, reserved: ReadonlySet<Id>, batchRooms: ReadonlySet<Id>,
) {
  const { room, roof, openings } = stamp
  const { polygonMm: ring, floorId } = room
  const added = addRoomWithSharedWalls(before, room, reserved)
  const { doc, buildingId, roomId } = added
  const building = doc.buildings.find(item => item.id === buildingId)
  const placed = doc.rooms.find(item => item.id === roomId)
  if (!building || !placed || !building.roomIds.includes(roomId)
    || building.roomIds.some(id => id !== roomId && !batchRooms.has(id))
    || before.rooms.some(other => other.floorId === floorId && ringsOverlap(other.polygonMm, ring))
    || before.privacyMasks.some(mask => mask.floorId === floorId && ringsOverlap(mask.polygonMm, ring))) return null

  // Topology may split and snap an edge. A stamp promises an exact layout, so reject
  // any such change and let the caller re-plan against the occupied plot.
  const walls = doc.walls.filter(wall => wall.roomIds.includes(roomId))
  const joined = walls.filter(wall => wall.roomIds.length === 2)
  if (walls.length !== ring.length || doc.walls.length !== before.walls.length + ring.length - joined.length) return null
  for (const wall of joined) {
    const other = before.rooms.find(neighbor => wall.roomIds.includes(neighbor.id))
    if (!stamp.frontage || !other?.frontage || other.visibility !== placed.visibility || other.layerId !== placed.layerId
      || wall.openings.length || wall.elevationMm !== placed.elevationMm
      || wall.heightMm !== (room.wallHeightMm ?? DEFAULT_WALL_HEIGHT_MM)
      || wall.thicknessMm !== (room.wallThicknessMm ?? DEFAULT_WALL_THICKNESS_MM)) return null
  }
  for (const existing of before.walls) {
    if (existing.floorId !== floorId || existing.roomIds.length) continue
    if (pointInPolygonMm(existing.startMm, ring) || pointInPolygonMm(existing.endMm, ring)
      || walls.some(wall => wallsConflict(wall, existing) || wallsConflict(existing, wall))) return null
  }
  const edges = ring.map((a, index) => {
    const b = ring[(index + 1) % ring.length]
    return walls.find(wall => (samePoint(wall.startMm, a) && samePoint(wall.endMm, b))
      || (wall.roomIds.length === 2 && samePoint(wall.startMm, b) && samePoint(wall.endMm, a)))
  })
  if (edges.some(wall => !wall)) return null
  const allocate = createWorldIdAllocator(doc, reserved)
  for (const { edgeIndex, kind, centerOffsetMm, widthMm, sillMm, heightMm } of openings) {
    const wall = edges[edgeIndex]
    if (!Number.isInteger(edgeIndex) || !wall || wall.roomIds.length !== 1 || sillMm + heightMm > wall.heightMm) return null
    const fit = clampOpeningOnWall(wall, centerOffsetMm, widthMm)
    if (!fit || fit.widthMm !== widthMm || fit.centerOffsetMm !== centerOffsetMm) return null
    wall.openings.push({ ...fit, id: allocate('opening'), wallId: wall.id, kind, sillMm, heightMm,
      state: 'closed', locked: false, secret: false, revealed: false })
  }
  if (stamp.frontage) placed.frontage = { ...stamp.frontage, roof, wallStyle: room.wallStyle ?? building.wallStyle }
  if (!joined.length) {
    if (placed.packId !== undefined) building.packId = placed.packId
    building.roof = roof
    if (stamp.facade) building.facade = stamp.facade
    building.name = room.name ?? building.name
  } else {
    building.name = '沿街联排'
  }
  return added
}
