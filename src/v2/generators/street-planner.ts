import {
  expandedBoundsMm, isLayerLocked, measurePathDeckMm,
  type BuildingStamp, type MaterialCategory, type PathV2, type RoofMaterialKind,
  type WallStyleKind, type WorldDocumentV2,
} from '@sceneweave/core'
import { roadEdgeWidthMm } from '@sceneweave/terrain'
import { createSeededRng } from './rng.js'
import { at, lotOpenings, MAX_DOOR_SHIFT_MM, rectangle, roadFrame, roundPoint, stableHash, type RoadFrame, type StreetSide } from './street-layout.js'
import { FLAT_ROOF_COPING_MM, collectStreetObstacles, streetFootprint, streetFootprintsOverlap, streetSiteBlocked } from './street-obstacles.js'
import { planTerracedStreet } from './terraced-street.js'

export interface StreetOptions {
  seed: number
  /** Relative to the drawing direction in the top-down editor. */
  side: StreetSide | 'both'
  setbackMm: number
  layout?: 'terraced' | 'detached'
  /** Keep terraced quay shops shallow and low. Used by the riverside preset. */
  quayside?: boolean
  /** Independent reroll counters indexed by the corresponding lot keys. */
  variants?: Readonly<Record<string, number>>
  /** Reuse preview lots on the same road when changing the street seed. */
  pinned?: readonly StreetLot[]
  /** Persistent districts keep a constant pitch instead of redistributing lots over the full length. */
  district?: { originMm: number; minStation: number; maxStation: number }
}

export interface StreetLot extends BuildingStamp {
  key: string
}

type RoofForm = 'street-gable' | 'end-gable' | 'hip' | 'flat'

export interface StreetProfile {
  walls: readonly WallStyleKind[]
  floor: MaterialCategory
  roofs: readonly RoofForm[]
  materials: readonly RoofMaterialKind[]
  names: readonly string[]
  pitchDeg: readonly [number, number]
}

const fantasy: StreetProfile = {
  walls: ['tavern-masonry', 'plaster-timber', 'timber-cabin'], floor: 'wood-floor',
  roofs: ['street-gable', 'end-gable', 'hip'], materials: ['terracotta', 'slate', 'wood-shingle'],
  names: ['瓦顶民居', '街坊工坊', '街边小铺', '旅人居所'], pitchDeg: [29, 43],
}

const profiles = new Map<string, StreetProfile>([
  ['fantasy-medieval', fantasy],
  ['fairytale-riverside', {
    walls: ['plaster-timber', 'timber-cabin', 'ruins-stone', 'tavern-masonry'], floor: 'wood-floor',
    roofs: ['street-gable', 'end-gable', 'hip'], materials: ['terracotta', 'slate', 'wood-shingle'],
    names: ['彩果铺', '溪边面包房', '风铃小屋', '织花工坊', '守桥人居所'], pitchDeg: [44, 57],
  }],
  ['cthulhu-investigation', {
    walls: ['tavern-masonry', 'plaster-timber'], floor: 'wood-floor',
    roofs: ['street-gable', 'end-gable', 'hip'], materials: ['slate', 'stone'],
    names: ['沿街排屋', '街坊店铺', '街边事务所'], pitchDeg: [30, 39],
  }],
  ['cyberpunk-industrial', {
    walls: ['plaster-timber', 'ruins-stone', 'timber-cabin'], floor: 'basalt-floor',
    roofs: ['flat'], materials: ['stone', 'slate'],
    names: ['设备站', '街边检修间', '沿街货仓', '管线工坊'], pitchDeg: [0, 0],
  }],
  ['modern-urban', {
    walls: ['plaster-timber', 'ruins-stone', 'tavern-masonry'], floor: 'basalt-floor',
    roofs: ['flat'], materials: ['stone', 'slate'],
    names: ['沿街门店', '街坊工作室', '街边小楼'], pitchDeg: [0, 0],
  }],
  ['ocean-archipelago', {
    walls: ['plaster-timber', 'timber-cabin', 'tavern-masonry'], floor: 'wood-floor',
    roofs: ['hip', 'end-gable', 'street-gable'], materials: ['wood-shingle', 'terracotta'],
    names: ['港口小屋', '船具铺', '临街仓舍', '渔民住家'], pitchDeg: [24, 36],
  }],
])

const FRONT_WIDTHS_MM = [3300, 3900, 4500, 5100, 5700]
const WALL_HEIGHTS_MM = [2600, 3020, 3440, 3860]
const DEPTHS_MM = [3900, 4500, 5200, 6000]
export const TARGET_SPACING_MM = 7200
const LOT_GAP_MM = 360
const MAX_STATIONS = 32
const MAX_SETBACK_MM = 30_000
const MAX_EAVE_MM = 380
const HOUSE_MARGIN_MM = MAX_EAVE_MM + FLAT_ROOF_COPING_MM + 12
const MAX_FRONT_JITTER_MM = 600
const MAX_SIDE_JITTER_MM = 680
const APPROACH_HALF_WIDTH_MM = MAX_DOOR_SHIFT_MM + MAX_SIDE_JITTER_MM + 650
const SHAPE_GROUPS = [0, 1, 2, 3]

interface Site {
  frame: RoadFrame
  frontMm: number
  widths: number[]
  depths: number[]
  building: ReturnType<typeof streetFootprint>
  access: ReturnType<typeof streetFootprint>
}

interface ReservedSite extends Site {
  key: string
  station: number
  shapeGroup: number
}

function buildLot(site: ReservedSite, road: PathV2, profile: StreetProfile, options: StreetOptions): StreetLot {
  const { key, shapeGroup, widths, depths } = site
  const baseSeed = stableHash(key) ^ options.seed
  const variants = options.variants
  const variant = variants && Object.hasOwn(variants, key) ? variants[key] : 0
  const reroll = Number.isSafeInteger(variant) ? variant : 0
  const detail = createSeededRng(baseSeed ^ Math.imul(reroll, 0x9e3779b1))
  const facade = createSeededRng(baseSeed ^ Math.imul(reroll, 0x9e3779b1) ^ 0x517cc1b7)
  const shapes = widths.flatMap((widthMm, w) => WALL_HEIGHTS_MM.flatMap((wallHeightMm, h) => profile.roofs.flatMap((form, r) =>
    (w + h + r) % SHAPE_GROUPS.length === shapeGroup ? [{ widthMm, wallHeightMm, form }] : [])))
  const original = createSeededRng(baseSeed).int(0, shapes.length - 1)
  const { widthMm, wallHeightMm, form } = shapes[((original + reroll % shapes.length) % shapes.length + shapes.length) % shapes.length]
  const depthMm = detail.pick(depths)
  const frontMm = site.frontMm + 150 * detail.int(0, MAX_FRONT_JITTER_MM / 150)
  // Break the grid within the reserved plot, without pushing either neighbour or its approach.
  const spare = Math.min(MAX_SIDE_JITTER_MM, (widths[widths.length - 1] - widthMm) / 2)
  const along = createSeededRng(baseSeed ^ Math.imul(reroll, 0x9e3779b1) ^ 0x69f97f51).int(-spare, spare)
  const frame = { ...site.frame, origin: at(site.frame, along, 0) }
  const polygonMm = rectangle(frame, widthMm / 2, frontMm, frontMm + depthMm).map(roundPoint)
  const dx = polygonMm[1].x - polygonMm[0].x, dy = polygonMm[1].y - polygonMm[0].y
  const axis = Math.abs(dx) > Math.abs(dy) || (Math.abs(dx) === Math.abs(dy) && dx * dy > 0) ? 'x' : 'y'
  const ridgeAxis = form === 'street-gable' ? axis : form === 'end-gable' ? (axis === 'x' ? 'y' : 'x') : 'auto'
  const chimney = form !== 'flat' && detail.chance(0.42)
  const wallStyle = detail.pick(profile.walls)
  return {
    key,
    facade: { seed: facade.int(0, 0xffffffff), weathering: facade.int(18, 82) / 100 },
    room: {
      floorId: road.floorId, ...(road.layerId !== undefined && { layerId: road.layerId }), visibility: road.visibility,
      name: detail.pick(profile.names), purpose: 'street-building', polygonMm, floorMaterial: profile.floor, wallStyle,
      wallHeightMm, wallThicknessMm: { 'tavern-masonry': 260, 'plaster-timber': 210, 'timber-cabin': 180, 'ruins-stone': 300, 'dungeon-stone': 320, 'cavern-rock': 380 }[wallStyle],
    },
    roof: {
      style: form === 'flat' || form === 'hip' ? form : 'gable', material: detail.pick(profile.materials),
      overhangMm: detail.pick([180, 250, 310, MAX_EAVE_MM]), pitchDeg: detail.int(...profile.pitchDeg), ridgeAxis,
      ...(chimney && { hasChimney: true, chimneyPositionMm: roundPoint(at(frame, detail.pick([-650, 650]), frontMm + depthMm * 0.65)) }),
    },
    openings: lotOpenings(polygonMm, detail),
  }
}

function reusablePin(lot: StreetLot, site: Site, road: PathV2): boolean {
  const { room, roof } = lot
  if (room.floorId !== road.floorId || room.layerId !== road.layerId || room.visibility !== road.visibility
    || room.polygonMm.length !== 4 || roof.overhangMm > MAX_EAVE_MM) return false
  const { frame, widths, depths, frontMm } = site
  return room.polygonMm.every(point => {
    const x = point.x - frame.origin.x, y = point.y - frame.origin.y
    const along = frame.tangent.x * x + frame.tangent.y * y
    const away = frame.normal.x * x + frame.normal.y * y
    return Math.abs(along) <= widths[widths.length - 1] / 2 + 1
      && away >= frontMm - 1 && away <= frontMm + MAX_FRONT_JITTER_MM + depths[depths.length - 1] + 1
  })
}

/** Reserve each lot and its entrance before rolling its house, so local variations never displace another lot. */
export function planStreet(doc: WorldDocumentV2, pathId: string, options: StreetOptions): StreetLot[] {
  const road = doc.paths.find(path => path.id === pathId)
  if (!road || road.kind !== 'road' || isLayerLocked(doc, road.layerId) || !Number.isFinite(options.seed)
    || !Number.isSafeInteger(options.setbackMm) || options.setbackMm < 0 || options.setbackMm > MAX_SETBACK_MM) return []
  const floor = doc.floors.find(item => item.id === road.floorId)
  if (!floor) return []
  const obstacles = collectStreetObstacles(doc, road.floorId, { road, setbackMm: options.setbackMm })
  const deck = obstacles && measurePathDeckMm(road)
  if (!obstacles || !deck) return []
  const profile = profiles.get(doc.packId) ?? fantasy
  if (options.layout === 'terraced') return planTerracedStreet(road, deck, floor.boundsMm, obstacles, profile, doc.packId, options)

  const fixed = options.district
  const count = fixed ? Math.min(256, fixed.maxStation - fixed.minStation + 1)
    : Math.max(1, Math.min(MAX_STATIONS, Math.round(deck.lengthMm / TARGET_SPACING_MM)))
  const spacing = fixed ? TARGET_SPACING_MM : deck.lengthMm / count
  const widths = FRONT_WIDTHS_MM.filter(width => width + 2 * HOUSE_MARGIN_MM + LOT_GAP_MM <= spacing)
  if (!widths.length) return []
  const compactWidths = widths.filter(width => width <= 4500)
  const sizes = [{ widths, depths: DEPTHS_MM }, { widths: compactWidths, depths: DEPTHS_MM.slice(0, 2) }]
  const sides: readonly StreetSide[] = options.side === 'both' ? ['left', 'right'] : [options.side]
  const sites: ReservedSite[] = []
  const prior = new Map<StreetSide, ReservedSite[]>()
  let boundsMm = floor.boundsMm
  const roadEdge = road.widthMm / 2 + roadEdgeWidthMm
  const frontMm = roadEdge + options.setbackMm + HOUSE_MARGIN_MM + 40

  const available = (site: Site): boolean =>
    !streetSiteBlocked(site.building, site.access, obstacles) && !sites.some(placed =>
      streetFootprintsOverlap(site.building, placed.building, LOT_GAP_MM)
      || streetFootprintsOverlap(site.building, placed.access) || streetFootprintsOverlap(site.access, placed.building))

  const findSite = (distanceMm: number, side: StreetSide): Site | undefined => {
    const nudgeMm = Math.min(850, spacing * 0.13)
    for (const shiftMm of [0, -nudgeMm, nudgeMm]) {
      const frame = roadFrame(deck, distanceMm + shiftMm, side)
      if (!frame) continue
      const access = streetFootprint(rectangle(frame, APPROACH_HALF_WIDTH_MM, roadEdge, frontMm + MAX_FRONT_JITTER_MM))
      for (const size of sizes) {
        const halfWidth = size.widths[size.widths.length - 1] / 2 + HOUSE_MARGIN_MM
        const building = streetFootprint(rectangle(frame, halfWidth, frontMm - HOUSE_MARGIN_MM,
          frontMm + MAX_FRONT_JITTER_MM + size.depths[size.depths.length - 1] + HOUSE_MARGIN_MM))
        const site = { ...size, frame, frontMm, building, access }
        if (!available(site)) continue
        const bounds = expandedBoundsMm(boundsMm, building.points.map(roundPoint))
        if ([bounds.x, bounds.y, bounds.width, bounds.height, bounds.x + bounds.width, bounds.y + bounds.height].every(Number.isSafeInteger)) {
          boundsMm = bounds
          return site
        }
      }
    }
  }

  for (let index = 0; index < count; index++) {
    const station = index + (fixed?.minStation ?? 0)
    const distance = (station + 0.5) * spacing + (fixed?.originMm ?? 0)
    if (fixed && (distance < 3000 || distance > deck.lengthMm - 3000)) continue
    for (const side of sides) {
      const site = findSite(distance, side)
      if (!site) continue
      const key = `${pathId}:${side}:${station}`
      const sameSide = prior.get(side) ?? []
      const across = prior.get(side === 'left' ? 'right' : 'left') ?? []
      const choices = SHAPE_GROUPS.filter(group => group !== sameSide.at(-1)?.shapeGroup
        && !across.some(neighbor => station - neighbor.station <= 1 && group === neighbor.shapeGroup))
      const shapeGroup = fixed ? stableHash(key) % SHAPE_GROUPS.length : createSeededRng(stableHash(key)).pick(choices)
      const reserved = { ...site, key, station, shapeGroup }
      prior.set(side, [...sameSide.slice(-1), reserved])
      sites.push(reserved)
    }
  }

  const pins = new Map(options.pinned?.map(lot => [lot.key, lot]))
  return sites.map(site => {
    const pin = pins.get(site.key)
    const lot = pin && reusablePin(pin, site, road) ? pin : buildLot(site, road, profile, options)
    if (doc.packId !== 'fantasy-medieval' || options.layout !== 'detached' || lot.frontage) return lot
    const roofTone = lot.roof.material === 'terracotta' ? 'clay' : lot.roof.material === 'wood-shingle' ? 'ochre' : 'slate'
    return { ...lot, frontage: { storeys: 1, roofTone } }
  })
}
