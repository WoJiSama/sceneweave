import {
  distancePointToSegmentMm, pointInPolygonMm, type LightV2, type PointMm, type PropV2, type RoomV2,
  type WallV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { at, roundPoint, stableHash, type RoadFrame } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

type SizeMm = readonly [width: number, depth: number, height: number]

interface Furnishing {
  category: PropV2['category']
  name: string
  size: SizeMm
  compactSize?: SizeMm
  tableware?: boolean
}

const stool = { category: 'stool', name: '矮凳', size: [420, 420, 460] } as const
const crate = { category: 'crate', name: '收纳木箱', size: [580, 470, 530] } as const
const residence: readonly Furnishing[] = [
  { category: 'bed', name: '住户床铺', size: [860, 1850, 740], compactSize: [700, 1800, 700] },
  { category: 'trestle-table', name: '住户餐桌', size: [1080, 620, 740], tableware: true },
  stool, crate,
]
const shop: readonly Furnishing[] = [
  { category: 'counter-kitchen', name: '柜台', size: [1400, 620, 920], compactSize: [1050, 550, 820] },
  { category: 'tool-rack', name: '货架', size: [900, 420, 1520] },
  { category: 'grain-sack', name: '备货布袋', size: [530, 500, 490] },
  stool,
]
const tavern: readonly Furnishing[] = [
  { ...shop[0], name: '吧台', tableware: true },
  stool, { category: 'barrel', name: '酒桶', size: [620, 620, 860] }, stool,
]
const workshop: readonly Furnishing[] = [
  { category: 'watch-table', name: '工作台', size: [1330, 670, 820] },
  { category: 'tool-rack', name: '工具架', size: [940, 430, 1610] },
  crate, stool,
]

function openingsOn(wall: WallV2) {
  const { startMm, endMm } = wall
  const dx = endMm.x - startMm.x, dy = endMm.y - startMm.y
  const length = Math.hypot(dx, dy)
  const pointAt = (offsetMm: number): PointMm => ({
    x: startMm.x + dx * offsetMm / length, y: startMm.y + dy * offsetMm / length,
  })
  return wall.openings.map(opening => ({
    ...opening,
    center: pointAt(opening.centerOffsetMm),
    edge: streetFootprint([
      pointAt(opening.centerOffsetMm - opening.widthMm / 2), pointAt(opening.centerOffsetMm + opening.widthMm / 2),
    ]),
  }))
}

function furnishRoom(room: RoomV2, walls: readonly WallV2[], rng: ReturnType<typeof createSeededRng>, color: string) {
  const [origin, frontEnd, , backStart] = room.polygonMm
  const front = walls.find(wall => distancePointToSegmentMm(origin, wall.startMm, wall.endMm).distMm < 2
    && distancePointToSegmentMm(frontEnd, wall.startMm, wall.endMm).distMm < 2)
  const door = front && openingsOn(front).find(opening => opening.kind === 'door' && !opening.secret && !opening.locked)
  if (!door) return
  const dx = frontEnd.x - origin.x, dy = frontEnd.y - origin.y
  const nx = backStart.x - origin.x, ny = backStart.y - origin.y
  const widthMm = Math.hypot(dx, dy), depthMm = Math.hypot(nx, ny)
  const frame: RoadFrame = { origin, tangent: { x: dx / widthMm, y: dy / widthMm }, normal: { x: nx / depthMm, y: ny / depthMm } }
  const heading = Math.round(Math.atan2(dy, dx) * 180 / Math.PI * 100) / 100
  const doorStationMm = (door.center.x - origin.x) * frame.tangent.x + (door.center.y - origin.y) * frame.tangent.y
  // A continuous aisle starts at the actual door position and reaches the back of the room.
  const aisle = propFootprint(at(frame, doorStationMm, depthMm / 2), door.widthMm + 240, depthMm + 60, heading)
  const wallEdges = walls.map(wall => ({ edge: streetFootprint([wall.startMm, wall.endMm]), thicknessMm: wall.thicknessMm }))
  const apertures = walls.flatMap(openingsOn)
  const use = room.mapLabel?.name ?? room.name
  const furniture = /酒馆|茶室|咖啡/.test(use) ? tavern
    : /工坊|工作室|检修|设备|事务所|铁铺|瓷坊/.test(use) ? workshop
      : /铺|店|面包房|货仓|仓舍|书局/.test(use) ? shop : residence
  const preferredSide = rng.chance(0.5) ? 'left' : 'right'
  const otherSide = preferredSide === 'left' ? 'right' : 'left'
  const insetMm = Math.max(255, Math.max(...walls.map(wall => wall.thicknessMm)) / 2 + 110)
  const inwardHeading = dx * ny - dy * nx > 0 ? heading : heading + 180
  const occupied: ReturnType<typeof propFootprint>[] = []
  const props: PropV2[] = []

  function place([width, depth, height]: SizeMm, index: number) {
    // Pull tall shelves and counters away from low windows before trying a smaller piece.
    const lowWindow = apertures.some(opening => opening.kind === 'window' && height >= opening.sillMm)
    const sides = index % 2 === 0 ? [preferredSide, otherSide] : [otherSide, preferredSide]
    for (const turn of [true, false]) {
      const halfWidthMm = (turn ? depth : width) / 2
      const halfDepthMm = (turn ? width : depth) / 2
      for (const side of sides) for (const offset of lowWindow ? [insetMm, 500] : [insetMm]) {
        const x = side === 'left' ? offset + halfWidthMm : widthMm - offset - halfWidthMm
        for (const fraction of [0.75, 0.3, 0.55, 0.18]) {
          const y = Math.min(depthMm - offset - halfDepthMm, Math.max(offset + halfDepthMm, depthMm * fraction))
          const rotationDeg = turn ? heading + (side === 'left' ? -90 : 90) : inwardHeading + (fraction > 0.5 ? 180 : 0)
          const positionMm = roundPoint(at(frame, x, y))
          const footprint = propFootprint(positionMm, width, depth, rotationDeg)
          if (!footprint.points.every(point => pointInPolygonMm(point, room.polygonMm))
            || streetFootprintsOverlap(footprint, aisle, 15)
            || wallEdges.some(wall => streetFootprintsOverlap(footprint, wall.edge, wall.thicknessMm / 2 + 90))
            || apertures.some(opening => streetFootprintsOverlap(footprint, opening.edge,
              opening.kind === 'door' ? 750 : height >= opening.sillMm ? 480 : 250))
            || occupied.some(other => streetFootprintsOverlap(footprint, other, 150))) continue
          occupied.push(footprint)
          return { positionMm, rotationDeg, sizeMm: { width, depth, height } }
        }
      }
    }
  }

  for (const [index, item] of furniture.entries()) {
    const placement = place(item.size, index) ?? (item.compactSize && place(item.compactSize, index))
    if (!placement) continue
    const prop: PropV2 = {
      ...placement, id: `interior-${room.id}-${index}`, floorId: room.floorId, roomId: room.id,
      layerId: room.layerId, packId: room.packId, visibility: room.visibility, layer: 'object',
      category: item.category, name: item.name, nameOrigin: 'generated',
      elevationMm: room.elevationMm,
    }
    props.push(prop)
    if (item.tableware) props.push({
      ...prop, id: `${prop.id}-tableware`, category: 'tableware', name: '桌上杯盘',
      elevationMm: prop.elevationMm + prop.sizeMm.height, sizeMm: { width: 360, depth: 260, height: 140 },
    })
  }
  if (!props.length) return
  const light: LightV2 = {
    id: `interior-light-${room.id}`, floorId: room.floorId, roomId: room.id, layerId: room.layerId, visibility: room.visibility,
    positionMm: roundPoint(at(frame, widthMm / 2, depthMm / 2)), elevationMm: room.elevationMm + 2240,
    radiusMm: 2300, intensity: 3.1, color,
  }
  return { props, light }
}

export function furnishStreetInteriors(world: WorldDocumentV2, seed: number, colors: readonly string[]): WorldDocumentV2 {
  const wallsByRoom = new Map<string, WallV2[]>()
  for (const wall of world.walls) for (const roomId of wall.roomIds) {
    const walls = wallsByRoom.get(roomId)
    if (walls) walls.push(wall)
    else wallsByRoom.set(roomId, [wall])
  }
  const props = [...world.props], lights = [...world.lights]
  for (const room of world.rooms) {
    const walls = wallsByRoom.get(room.id)
    if (!walls || room.purpose !== 'street-building' || room.polygonMm.length !== 4) continue
    const rng = createSeededRng(seed ^ stableHash(`street-interior:${room.id}`))
    const interior = furnishRoom(room, walls, rng, rng.pick(colors))
    if (!interior) continue
    props.push(...interior.props)
    lights.push(interior.light)
  }
  return { ...world, props, lights }
}
