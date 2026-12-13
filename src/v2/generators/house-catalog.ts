import {
  DEFAULT_WALL_THICKNESS_MM, expandedBoundsMm, isLayerLocked, propRotationAxes, wallLengthMm, type AssemblyV2,
  type BuildingStamp, type PointMm, type RoofMaterialKind, type Visibility, type WallStyleKind, type WorldDocumentV2,
} from '@sceneweave/core'
import { createSeededRng } from './rng.js'
import { collectStreetObstacles, streetFootprint, streetSiteBlocked } from './street-obstacles.js'

export interface HouseCatalogPlacement {
  floorId: string
  /** Building center. The unrotated entrance faces the top of the map. */
  originMm: PointMm
  /** Clockwise in plan view. */
  quarterTurns?: AssemblyV2['quarterTurns']
  layerId?: string
  visibility?: Visibility
}

const WIDTHS_MM = [5000, 5500, 6000, 6500, 7000]
const DEPTHS_MM = [4200, 4800, 5400, 6000]
const HEIGHTS_MM = [2700, 3060, 3420, 3780]
const WALL_STYLES = ['tavern-masonry', 'plaster-timber', 'timber-cabin'] as const satisfies readonly WallStyleKind[]
const ROOF_FORMS = ['street-gable', 'end-gable', 'hip'] as const
const PITCHES_DEG = [28, 36, 42]
const ROOF_MATERIALS = ['terracotta', 'slate', 'wood-shingle'] as const satisfies readonly RoofMaterialKind[]
const EAVES_MM = [180, 270, 360]
const CHIMNEY_SIDES = [0, -1, 1]
const DOOR_SHIFTS_MM = [-250, -450, -650]
const DOOR_WIDTHS_MM = [900, 1100]

type StampOpening = BuildingStamp['openings'][number]
type WindowModule = Pick<StampOpening, 'widthMm' | 'sillMm' | 'heightMm'>
type WindowLayout = readonly (readonly [positionPercent: number, window: WindowModule])[]

const narrow = { widthMm: 620, sillMm: 1040, heightMm: 860 }
const standard = { widthMm: 760, sillMm: 960, heightMm: 1000 }
const wide = { widthMm: 900, sillMm: 860, heightMm: 1120 }
const high = { widthMm: 720, sillMm: 1380, heightMm: 670 }
const FRONT_WINDOWS = [narrow, standard, wide]
const SIDE_LAYOUTS: readonly WindowLayout[] = [
  [], [[50, narrow]], [[50, wide]], [[28, high]], [[72, high]],
  [[26, narrow], [74, narrow]], [[26, wide], [74, wide]], [[26, standard], [74, wide]],
]
const REAR_LAYOUTS: readonly WindowLayout[] = [
  [], [[50, standard]], [[28, narrow], [72, narrow]], [[22, narrow], [50, standard], [78, narrow]],
]

/** Cardinality of the physical module choices. Placement, orientation, and weathering are outside this product. */
export const HOUSE_CATALOG_SIZE = [
  WIDTHS_MM, DEPTHS_MM, HEIGHTS_MM, WALL_STYLES, ROOF_FORMS, PITCHES_DEG, ROOF_MATERIALS, EAVES_MM, CHIMNEY_SIDES,
  DOOR_SHIFTS_MM, DOOR_WIDTHS_MM, FRONT_WINDOWS, SIDE_LAYOUTS, SIDE_LAYOUTS, REAR_LAYOUTS,
].reduce((size, choices) => size * choices.length, 1)

function windows(edgeIndex: number, lengthMm: number, layout: WindowLayout, reversed = false): StampOpening[] {
  return layout.map(([positionPercent, module]) => ({
    ...module, edgeIndex, kind: 'window', centerOffsetMm: lengthMm * (reversed ? 100 - positionPercent : positionPercent) / 100,
  }))
}

/** One house per zero-based index. The door identifies the frontage and its offset distinguishes mirrored copies. */
export function buildCatalogHouse(index: number, placement: HouseCatalogPlacement): BuildingStamp {
  if (!Number.isSafeInteger(index) || index < 0 || index >= HOUSE_CATALOG_SIZE) throw new RangeError('Unknown house index')
  const { floorId, originMm, quarterTurns = 0, layerId, visibility = 'public' } = placement
  if (![0, 1, 2, 3].includes(quarterTurns) || !Number.isSafeInteger(originMm.x) || !Number.isSafeInteger(originMm.y)) {
    throw new RangeError('Invalid house placement')
  }
  // 1,000,003 is coprime to the catalog size, whose prime factors are 2, 3 and 5.
  // Multiplication permutes the mixed-radix numbers and varies several modules between consecutive houses.
  let remaining = index * 1_000_003 % HOUSE_CATALOG_SIZE
  function take<T>(choices: readonly T[]): T {
    const choice = choices[remaining % choices.length]
    remaining = Math.floor(remaining / choices.length)
    return choice
  }

  const widthMm = take(WIDTHS_MM)
  const depthMm = take(DEPTHS_MM)
  const wallHeightMm = take(HEIGHTS_MM)
  const wallStyle = take(WALL_STYLES)
  const form = take(ROOF_FORMS)
  const pitchDeg = take(PITCHES_DEG)
  const material = take(ROOF_MATERIALS)
  const overhangMm = take(EAVES_MM)
  const chimneySide = take(CHIMNEY_SIDES)
  const doorShiftMm = take(DOOR_SHIFTS_MM)
  const doorWidthMm = take(DOOR_WIDTHS_MM)
  const frontWindows = take(FRONT_WINDOWS)
  const rightWindows = take(SIDE_LAYOUTS)
  const leftWindows = take(SIDE_LAYOUTS)
  const rearWindows = take(REAR_LAYOUTS)

  const { cos, sin } = propRotationAxes(quarterTurns * 90)
  function point(x: number, y: number): PointMm {
    return { x: originMm.x + cos * x - sin * y, y: originMm.y + sin * x + cos * y }
  }
  const halfWidth = widthMm / 2, halfDepth = depthMm / 2
  const polygonMm = [point(-halfWidth, -halfDepth), point(halfWidth, -halfDepth),
    point(halfWidth, halfDepth), point(-halfWidth, halfDepth)]
  if (!polygonMm.every(({ x, y }) => Number.isSafeInteger(x) && Number.isSafeInteger(y))) throw new RangeError('House exceeds integer coordinates')
  const widthAxis = quarterTurns % 2 === 0 ? 'x' : 'y'
  const depthAxis = widthAxis === 'x' ? 'y' : 'x'
  const facade = createSeededRng(index ^ 0x7d368b51)
  return {
    room: {
      name: '沿街民居', purpose: 'street-building', floorId, ...(layerId !== undefined && { layerId }), visibility, polygonMm,
      wallStyle, wallThicknessMm: { 'tavern-masonry': 260, 'plaster-timber': 210, 'timber-cabin': 180 }[wallStyle],
      wallHeightMm, floorMaterial: 'wood-floor',
    },
    roof: {
      style: form === 'hip' ? 'hip' : 'gable', material, pitchDeg, overhangMm,
      ridgeAxis: form === 'street-gable' ? widthAxis : form === 'end-gable' ? depthAxis : 'auto',
      ...(chimneySide !== 0 && { hasChimney: true, chimneyPositionMm: point(chimneySide * 1000, 850) }),
    },
    openings: [
      { edgeIndex: 0, kind: 'door', centerOffsetMm: halfWidth + doorShiftMm, widthMm: doorWidthMm, sillMm: 0, heightMm: 2150 },
      { ...frontWindows, edgeIndex: 0, kind: 'window', centerOffsetMm: 720 },
      { ...frontWindows, edgeIndex: 0, kind: 'window', centerOffsetMm: widthMm - 720 },
      ...windows(1, depthMm, rightWindows),
      ...windows(2, widthMm, rearWindows),
      ...windows(3, depthMm, leftWindows, true),
    ],
    facade: { seed: facade.int(0, 0xffffffff), weathering: facade.int(18, 82) / 100 },
    frontage: { storeys: 1, roofTone: material === 'terracotta' ? 'clay' : material === 'slate' ? 'slate' : 'ochre' },
  }
}

/** Give the roof eaves, structural walls and doorway physical clearance on the target floor. */
export function canPlaceCatalogHouse(doc: WorldDocumentV2, stamp: BuildingStamp): boolean {
  const { room, roof, openings } = stamp
  const floor = doc.floors.find(item => item.id === room.floorId)
  const door = openings.find(opening => opening.kind === 'door')
  const points = room.polygonMm
  if (!floor || isLayerLocked(doc, room.layerId) || !door || door.edgeIndex !== 0 || points.length !== 4
    || !points.every(({ x, y }) => Number.isSafeInteger(x) && Number.isSafeInteger(y))) return false
  const { bounds } = streetFootprint(points)
  const margin = Math.max(roof.overhangMm, (room.wallThicknessMm ?? DEFAULT_WALL_THICKNESS_MM) / 2) + 12
  const x0 = bounds.minX - margin, x1 = bounds.maxX + margin
  const y0 = bounds.minY - margin, y1 = bounds.maxY + margin
  const building = streetFootprint([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }])
  const expanded = expandedBoundsMm(floor.boundsMm, building.points)
  if (![expanded.x, expanded.y, expanded.width, expanded.height, expanded.x + expanded.width,
    expanded.y + expanded.height].every(Number.isSafeInteger)) return false

  const [a, b] = points
  const length = wallLengthMm({ startMm: a, endMm: b })
  const { centerOffsetMm, widthMm } = door
  if (!(centerOffsetMm - widthMm / 2 > 0 && centerOffsetMm + widthMm / 2 < length)) return false
  const tx = (b.x - a.x) / length, ty = (b.y - a.y) / length
  const halfWidth = widthMm / 2 + 240
  function nearDoor(acrossMm: number, outMm: number): PointMm {
    return { x: a.x + tx * (centerOffsetMm + acrossMm) + ty * outMm,
      y: a.y + ty * (centerOffsetMm + acrossMm) - tx * outMm }
  }
  const access = streetFootprint([nearDoor(-halfWidth, 0), nearDoor(halfWidth, 0),
    nearDoor(halfWidth, 1200), nearDoor(-halfWidth, 1200)])
  const obstacles = collectStreetObstacles(doc, room.floorId)
  return !!obstacles && !streetSiteBlocked(building, access, obstacles, true)
}
