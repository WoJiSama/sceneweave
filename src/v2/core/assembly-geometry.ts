import polygonClipping from 'polygon-clipping'
import { getTokenFootprintMm } from './map-token.js'
import { getTacticalGrid } from './tactical-grid.js'
import { WALL_SNAP_MM } from './topology.js'
import type { AssemblyV2, BoundsMm, FloorV2, PointMm, TacticalGridV2, TerrainAreaV2, WallV2, WorldDocumentV2 } from './world.js'

export type AssemblyContent = Pick<WorldDocumentV2, 'buildings' | 'rooms' | 'walls' | 'terrainAreas' | 'paths' | 'props' | 'lights' | 'privacyMasks' | 'notes'>
export type QuarterTurns = AssemblyV2['quarterTurns']

export function addQuarterTurns(a: number, b: number): QuarterTurns {
  return (((a + b) % 4 + 4) % 4) as QuarterTurns
}

export function assemblyPointTransform(from: PointMm, to: PointMm, turns: QuarterTurns) {
  return ({ x, y }: PointMm): PointMm => {
    x -= from.x
    y -= from.y
    const [dx, dy] = turns === 0 ? [x, y] : turns === 1 ? [-y, x] : turns === 2 ? [-x, -y] : [y, -x]
    const transformed = { x: to.x + dx, y: to.y + dy }
    if (![x, y, transformed.x, transformed.y].every(Number.isSafeInteger)) throw new Error('建筑坐标超出支持的范围。')
    return transformed
  }
}

export function boundsOfPointsMm(points: Iterable<PointMm>): BoundsMm | undefined {
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const point of points) {
    x = Math.min(x, point.x)
    y = Math.min(y, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  if (x !== Infinity) return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(maxX) - Math.floor(x), height: Math.ceil(maxY) - Math.floor(y) }
}

export function boundsCornersMm({ x, y, width, height }: BoundsMm): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

export function boundsCenterMm({ x, y, width, height }: BoundsMm): PointMm {
  return { x: x + Math.round(width / 2), y: y + Math.round(height / 2) }
}

export function isMapGround(area: TerrainAreaV2, floor: FloorV2): boolean {
  if (area.priority !== 0 || area.kind !== 'ground' || area.visibility !== 'public' || area.textureAssetId || area.layerId
    || area.elevationMm !== floor.elevationMm || area.polygonMm.length !== 4) return false
  if (area.id === 'base-ground') return true
  return boundsCornersMm(floor.boundsMm).every(corner => area.polygonMm.some(point => point.x === corner.x && point.y === corner.y))
}

function* contentPoints(content: AssemblyContent, floorId: string, grid: TacticalGridV2): Generator<PointMm> {
  for (const room of content.rooms) if (room.floorId === floorId) yield* room.polygonMm
  for (const wall of content.walls) if (wall.floorId === floorId) yield* [wall.startMm, wall.endMm]
  for (const area of content.terrainAreas) if (area.floorId === floorId) yield* area.polygonMm
  for (const mask of content.privacyMasks) if (mask.floorId === floorId) yield* mask.polygonMm
  for (const path of content.paths) {
    if (path.floorId !== floorId) continue
    const radius = path.widthMm / 2
    for (const { x, y } of path.centerlineMm) yield* [{ x: x - radius, y: y - radius }, { x: x + radius, y: y + radius }]
  }
  for (const prop of content.props) {
    if (prop.floorId !== floorId) continue
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const { x, y } = prop.positionMm
    const angle = prop.rotationDeg * Math.PI / 180
    const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
    const w = (prop.scale ?? 1) * (width * cos + depth * sin) / 2
    const d = (prop.scale ?? 1) * (width * sin + depth * cos) / 2
    yield* [{ x: x - w, y: y - d }, { x: x + w, y: y + d }]
  }
  for (const entity of [...content.lights, ...content.notes]) if (entity.floorId === floorId) yield entity.positionMm
}

export function assemblyContentBoundsMm(content: AssemblyContent, floorId: string, grid: WorldDocumentV2['grid']) {
  const bounds = boundsOfPointsMm(contentPoints(content, floorId, getTacticalGrid({ grid })))
  if (!bounds) return undefined
  return { ...bounds, width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) }
}

export function hasNonFlatHeightfield(floor: FloorV2): boolean {
  return floor.heightfield?.rleMm.some((value, index) => index % 2 === 1 && value !== 0) ?? false
}

function boundsOverlap(a: BoundsMm, b: BoundsMm): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

export function ringsOverlap(a: PointMm[], b: PointMm[]): boolean {
  if (!boundsOverlap(boundsOfPointsMm(a)!, boundsOfPointsMm(b)!)) return false
  const ring = (points: PointMm[]): [number, number][] => points.map(({ x, y }) => [x, y])
  return polygonClipping.intersection([ring(a)], [ring(b)]).length > 0
}

export function wallsConflict(a: WallV2, b: WallV2): boolean {
  if (a.elevationMm + a.heightMm <= b.elevationMm || b.elevationMm + b.heightMm <= a.elevationMm) return false
  const dx = a.endMm.x - a.startMm.x, dy = a.endMm.y - a.startMm.y
  const length = Math.hypot(dx, dy)
  const sx = b.startMm.x - a.startMm.x, sy = b.startMm.y - a.startMm.y
  const ex = b.endMm.x - a.startMm.x, ey = b.endMm.y - a.startMm.y
  const startSide = (dx * sy - dy * sx) / length, endSide = (dx * ey - dy * ex) / length
  if (Math.abs(startSide) <= WALL_SNAP_MM && Math.abs(endSide) <= WALL_SNAP_MM) {
    const start = (dx * sx + dy * sy) / length, end = (dx * ex + dy * ey) / length
    return Math.min(length, Math.max(start, end)) - Math.max(0, Math.min(start, end)) > 1e-6
  }
  if (startSide * endSide >= 0) return false
  const t = startSide / (startSide - endSide)
  const along = (dx * (sx + (ex - sx) * t) + dy * (sy + (ey - sy) * t)) / length
  return along > 0 && along < length
}

export function assertAssemblyFits(content: AssemblyContent, other: AssemblyContent, floors: readonly FloorV2[], grid: WorldDocumentV2['grid']) {
  for (const floor of floors) {
    const onFloor = (entity: { floorId: string }) => entity.floorId === floor.id
    const rooms = content.rooms.filter(onFloor)
    const walls = content.walls.filter(onFloor)
    const masks = content.privacyMasks.filter(onFloor)
    const hostRooms = other.rooms.filter(onFloor)
    const hostWalls = other.walls.filter(onFloor)
    const hostMasks = other.privacyMasks.filter(onFloor)
    if (rooms.some(room => hostRooms.some(host => ringsOverlap(room.polygonMm, host.polygonMm)))
      || walls.some(wall => hostWalls.some(host => wallsConflict(wall, host) || wallsConflict(host, wall)))) {
      throw new Error('落点与现有房间或墙体重叠。请留出间距，让建筑可独立移动。')
    }
    if (masks.some(mask => hostRooms.some(room => ringsOverlap(mask.polygonMm, room.polygonMm)))
      || rooms.some(room => hostMasks.some(mask => ringsOverlap(room.polygonMm, mask.polygonMm)))) {
      throw new Error('落点与现有房间或建筑的隐私遮罩交叠。请选择其他位置。')
    }
    if (floor.heightfield && hasNonFlatHeightfield(floor)) {
      const bounds = assemblyContentBoundsMm(content, floor.id, grid)
      const { originMm, cols, rows, cellSizeMm } = floor.heightfield
      if (bounds && boundsOverlap(bounds, { ...originMm, width: (cols - 1) * cellSizeMm, height: (rows - 1) * cellSizeMm })) {
        throw new Error('该落点覆盖起伏地表。请选择平整位置。')
      }
    }
  }
}
