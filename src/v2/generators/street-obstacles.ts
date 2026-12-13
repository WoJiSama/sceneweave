import {
  distancePointToSegmentMm, getTacticalGrid, getTokenFootprintMm, measurePathDeckMm, pointInPolygonMm, propRotationAxes,
  WALL_SNAP_MM, type PathV2, type PointMm, type WorldDocumentV2,
} from '@sceneweave/core'
import { roadEdgeWidthMm } from '@sceneweave/terrain'

interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface Footprint {
  points: PointMm[]
  bounds: Bounds
}

interface Obstacle extends Footprint {
  clearanceMm: number
  kind?: 'road' | 'source-road'
}

const MAX_OBSTACLE_VERTICES = 100_000
/** Outward reach of the 3D parapet coping, measured from a flat roof's slab edge. */
export const FLAT_ROOF_COPING_MM = 140

export function streetFootprint(points: PointMm[]): Footprint {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const { x, y } of points) {
    bounds.minX = Math.min(bounds.minX, x)
    bounds.minY = Math.min(bounds.minY, y)
    bounds.maxX = Math.max(bounds.maxX, x)
    bounds.maxY = Math.max(bounds.maxY, y)
  }
  return { points, bounds }
}

function boundsOverlap(a: Bounds, b: Bounds, margin: number): boolean {
  return a.minX <= b.maxX + margin && b.minX <= a.maxX + margin
    && a.minY <= b.maxY + margin && b.minY <= a.maxY + margin
}

function turn(a: PointMm, b: PointMm, c: PointMm): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function segmentsOverlap(a: PointMm, b: PointMm, c: PointMm, d: PointMm, margin: number): boolean {
  const overlapX = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
  const overlapY = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y))
  if (overlapX < -margin || overlapY < -margin) return false
  if (overlapX >= 0 && overlapY >= 0
    && turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0) return true
  return margin > 0 && (distancePointToSegmentMm(a, c, d).distMm <= margin
    || distancePointToSegmentMm(b, c, d).distMm <= margin || distancePointToSegmentMm(c, a, b).distMm <= margin
    || distancePointToSegmentMm(d, a, b).distMm <= margin)
}

export function streetFootprintsOverlap(a: Footprint, b: Footprint, margin = 0): boolean {
  if (!boundsOverlap(a.bounds, b.bounds, margin)) return false
  for (let i = 0; i < a.points.length; i++) {
    const start = a.points[i], end = a.points[(i + 1) % a.points.length]
    for (let j = 0; j < b.points.length; j++) {
      if (segmentsOverlap(start, end, b.points[j], b.points[(j + 1) % b.points.length], margin)) return true
    }
  }
  return pointInPolygonMm(a.points[0], b.points) || pointInPolygonMm(b.points[0], a.points)
}

export function collectStreetObstacles(
  doc: WorldDocumentV2, floorId: string, street?: { road: PathV2; setbackMm: number },
): Obstacle[] | undefined {
  const obstacles: Obstacle[] = []
  let vertices = 0
  function add(points: PointMm[], clearanceMm = 0, kind?: Obstacle['kind']): boolean {
    vertices += points.length
    if (vertices > MAX_OBSTACLE_VERTICES) return false
    obstacles.push({ ...streetFootprint(points), clearanceMm, kind })
    return true
  }

  for (const path of doc.paths) {
    if (path.floorId !== floorId) continue
    if ((path.centerlineMm.length - 1) * 4 > MAX_OBSTACLE_VERTICES - vertices) return
    const widthMm = path.widthMm + (path.kind === 'road' ? 2 * roadEdgeWidthMm : 0)
    const corners = measurePathDeckMm({ ...path, widthMm })?.corners ?? []
    const kind = street?.road === path ? 'source-road' : path.kind === 'road' ? 'road' : undefined
    const clearanceMm = kind === 'source-road' ? street?.setbackMm ?? 0 : 0
    for (let i = 1; i < corners.length; i++) {
      const before = corners[i - 1], after = corners[i]
      if (!add([before.left, after.left, after.right, before.right], clearanceMm, kind)) return
    }
  }

  const roofs = new Map(doc.buildings.filter(building => building.floorId === floorId).map(building => [building.id, building.roof]))
  for (const room of doc.rooms) {
    if (room.floorId !== floorId) continue
    const roof = room.frontage?.roof ?? (room.buildingId ? roofs.get(room.buildingId) : undefined)
    const clearanceMm = roof && roof.style !== 'none'
      ? 2 * roof.overhangMm + (roof.style === 'flat' ? Math.SQRT2 * FLAT_ROOF_COPING_MM : 0) : 0
    if (!add(room.polygonMm, clearanceMm)) return
  }
  for (const wall of doc.walls) {
    if (wall.floorId === floorId && !add([wall.startMm, wall.endMm], wall.thicknessMm / 2 + WALL_SNAP_MM)) return
  }
  for (const area of doc.terrainAreas) {
    if (area.floorId === floorId && area.kind === 'water' && !add(area.polygonMm)) return
  }
  for (const mask of doc.privacyMasks) {
    if (mask.floorId === floorId && !add(mask.polygonMm)) return
  }
  const grid = getTacticalGrid(doc)
  for (const prop of doc.props) {
    if (prop.floorId !== floorId) continue
    if (prop.layer === 'ground' && prop.isDecoration && !prop.token && !prop.sightlineSegmentsMm?.length) continue
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const scale = prop.token ? 1 : prop.scale ?? 1
    const x = width * scale / 2, y = depth * scale / 2
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const corners = [[-x, -y], [x, -y], [x, y], [-x, y]].map(([u, v]) => ({
      x: prop.positionMm.x + u * cos - v * sin, y: prop.positionMm.y + u * sin + v * cos,
    }))
    if (!add(corners)) return
  }
  return obstacles
}

export function streetSiteBlocked(building: Footprint, access: Footprint, obstacles: readonly Obstacle[], allowRoadAccess = false): boolean {
  return obstacles.some(obstacle => streetFootprintsOverlap(building, obstacle, obstacle.clearanceMm)
    || (obstacle.kind !== 'source-road' && !(allowRoadAccess && obstacle.kind === 'road')
      && streetFootprintsOverlap(access, obstacle, obstacle.clearanceMm)))
}
