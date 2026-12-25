import {
  filterWorldForAudience, getTacticalGrid, getTokenFootprintMm, measurePathDeckMm, propRotationAxes, transformPropSightlinesToWorldMm,
  wallLengthMm, type Id, type PathV2, type PointMm, type PropV2, type RoomV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { roadEdgeWidthMm } from '@sceneweave/terrain'
import { FLAT_ROOF_COPING_MM, streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

type Footprint = ReturnType<typeof streetFootprint>
type Bounds = Footprint['bounds']

interface Blocker {
  shape: Footprint
  paddingMm: number
  styles?: string | readonly string[]
  id?: Id
}

/** Index short edges and props locally, retaining only the large bounds in a fallback list. */
export class FillClearance {
  private readonly all: Blocker[] = []
  private readonly spanning: Blocker[] = []
  private readonly cells = new Map<string, Blocker[]>()

  constructor(private readonly cellMm: number) {}

  /** Geometry, including the actual setbacks, is the only input to blocks(). Duplicate blockers are equivalent. */
  footprintBounds(): ReadonlyMap<string, Bounds> {
    const result = new Map<string, Bounds>()
    for (const { shape: { points, bounds }, paddingMm: pad } of this.all) {
      const key = JSON.stringify([pad, ...points.map(p => [p.x, p.y])])
      result.set(key, { minX: bounds.minX - pad, minY: bounds.minY - pad, maxX: bounds.maxX + pad, maxY: bounds.maxY + pad })
    }
    return result
  }

  add(shape: Footprint, paddingMm = 0, styles?: Blocker['styles'], id?: Id) {
    const blocker: Blocker = { shape, paddingMm, styles, id }
    this.all.push(blocker)
    if (this.visitCells(shape.bounds, paddingMm, key => {
      const cell = this.cells.get(key)
      if (cell) cell.push(blocker)
      else this.cells.set(key, [blocker])
    }) === undefined) this.spanning.push(blocker)
  }

  blocks(shape: Footprint, gapMm: number, style?: string): boolean {
    const matches = (row: Blocker) => (style === undefined || (typeof row.styles === 'string' ? style === row.styles : row.styles?.includes(style) === true))
      && streetFootprintsOverlap(shape, row.shape, row.paddingMm + gapMm)
    return this.someNear(shape, gapMm, matches)
  }

  conflictIds(shape: Footprint, gapMm: number): Id[] {
    const ids = new Set<Id>()
    this.someNear(shape, gapMm, row => {
      if (row.id && !ids.has(row.id) && streetFootprintsOverlap(shape, row.shape, row.paddingMm + gapMm)) ids.add(row.id)
      return false
    })
    return [...ids].sort()
  }

  private someNear(shape: Footprint, gapMm: number, matches: (row: Blocker) => boolean): boolean {
    if (this.spanning.some(matches)) return true
    const found = this.visitCells(shape.bounds, gapMm, key => this.cells.get(key)?.some(matches))
    return found ?? this.all.some(matches)
  }

  private visitCells(bounds: Bounds, margin: number, visit: (key: string) => boolean | void): boolean | undefined {
    const { minX, minY, maxX, maxY } = bounds
    const x0 = Math.floor((minX - margin) / this.cellMm), x1 = Math.floor((maxX + margin) / this.cellMm)
    const y0 = Math.floor((minY - margin) / this.cellMm), y1 = Math.floor((maxY + margin) / this.cellMm)
    if (![x0, x1, y0, y1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (y1 - y0 + 1) > 64) return
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (visit(`${x}/${y}`)) return true
    return false
  }
}

export function roadHalfWidthMm(path: PathV2): number {
  return path.widthMm / 2 + roadEdgeWidthMm + 31
}

export function propFootprint(point: PointMm, widthMm: number, depthMm: number, heading: number): Footprint {
  const { cos, sin } = propRotationAxes(heading)
  return streetFootprint([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({
    x: point.x + (x * widthMm * cos - y * depthMm * sin) / 2,
    y: point.y + (x * widthMm * sin + y * depthMm * cos) / 2,
  })))
}

const DOOR_SWING_MM = 700
const WATER_EDGE_MM = 150
const MAX_OBSTACLE_VERTICES = 300_000

export function collectFillBlockers(
  doc: WorldDocumentV2, floorId: string, cellMm: number, room?: RoomV2, chosenRoad?: PathV2, setbackMm = 0,
  options?: { publicOnly?: boolean; vegetationPaddingMm?: number },
) {
  const publicView = options?.publicOnly === true ? filterWorldForAudience(doc, 'player', floorId) : undefined
  const source = publicView ?? doc
  // The projection copies its rows. Resolve positional selections against those copies as well.
  const interior = publicView && room ? publicView.rooms.find(r => r.id === room.id) : room
  const selectedRoad = publicView && chosenRoad ? publicView.paths.find(p => p.id === chosenRoad.id) : chosenRoad
  const obstacles = new FillClearance(cellMm)
  let vertices = 0
  function add(id: Id, points: PointMm[], paddingMm = 0) {
    vertices += points.length
    if (vertices <= MAX_OBSTACLE_VERTICES && points.length >= 2) obstacles.add(streetFootprint(points), paddingMm, undefined, id)
  }

  const roofByBuilding = new Map(source.buildings.filter(building => building.floorId === floorId).map(building => [building.id, building.roof]))
  for (const other of source.rooms) {
    if (other.floorId !== floorId || other === interior) continue
    const roof = other.frontage?.roof ?? (other.buildingId ? roofByBuilding.get(other.buildingId) : undefined)
    const eaves = roof && roof.style !== 'none' && !interior
      ? 2 * roof.overhangMm + (roof.style === 'flat' ? Math.SQRT2 * FLAT_ROOF_COPING_MM : 0) : 0
    add(other.id, other.polygonMm, eaves)
  }
  for (const mask of source.privacyMasks) if (mask.floorId === floorId) add(mask.id, 'outerMm' in mask ? mask.outerMm : mask.polygonMm)
  for (const area of source.terrainAreas) {
    if (area.floorId === floorId && area.kind === 'water') add(area.id, area.polygonMm, WATER_EDGE_MM)
  }
  for (const path of source.paths) {
    if (path.floorId !== floorId) continue
    const chosen = path === selectedRoad
    if (vertices + path.centerlineMm.length * 4 > MAX_OBSTACLE_VERTICES) return
    if (path.kind !== 'road' || path.centerlineMm.length > 2) {
      const corners = measurePathDeckMm(path)?.corners ?? []
      for (let i = 1; i < corners.length; i++) {
        const a = corners[i - 1], b = corners[i]
        add(path.id, [a.left, b.left, b.right, a.right], chosen ? setbackMm + roadEdgeWidthMm : 100)
      }
    }
    if (path.kind === 'road' || path.kind === 'bridge') {
      for (let i = 1; i < path.centerlineMm.length; i++) {
        add(path.id, [path.centerlineMm[i - 1], path.centerlineMm[i]], roadHalfWidthMm(path) + (chosen ? setbackMm : 100))
      }
    }
  }
  for (const wall of source.walls) {
    if (wall.floorId !== floorId) continue
    const { startMm: a, endMm: b, thicknessMm } = wall
    add(wall.id, [a, b], thicknessMm / 2 + 25)
    const length = wallLengthMm(wall)
    if (!length) continue
    for (const opening of wall.openings) {
      if (opening.kind !== 'door') continue
      const along = (offset: number) => ({ x: a.x + (b.x - a.x) * offset / length, y: a.y + (b.y - a.y) * offset / length })
      add(opening.id, [along(opening.centerOffsetMm - opening.widthMm / 2), along(opening.centerOffsetMm + opening.widthMm / 2)], DOOR_SWING_MM)
    }
  }
  const grid = getTacticalGrid(source)
  for (const prop of source.props) {
    if (prop.floorId !== floorId) continue
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const scale = prop.token ? 1 : prop.scale ?? 1
    const vegetation = ['pine-tree', 'broadleaf-tree', 'fern', 'grass-tuft', 'flower-patch'].includes(prop.category)
    add(prop.id, propFootprint(prop.positionMm, width * scale, depth * scale, prop.rotationDeg).points,
      vegetation ? options?.vegetationPaddingMm : 0)
    for (const segment of transformPropSightlinesToWorldMm(prop)) add(prop.id, segment)
  }
  return vertices <= MAX_OBSTACLE_VERTICES ? obstacles : undefined
}

