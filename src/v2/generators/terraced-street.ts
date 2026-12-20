import { expandedBoundsMm, wallLengthMm, type BoundsMm, type PathV2, type PointMm, type WallStyleKind } from '@sceneweave/core'
import { roadEdgeWidthMm } from '@sceneweave/terrain'
import { createSeededRng } from './rng.js'
import {
  at, lotOpenings, rectangle, roadFrame, roadPointAt, roundPoint, stableHash, type RoadDeck, type StreetSide,
} from './street-layout.js'
import type { StreetLot, StreetOptions, StreetProfile } from './street-planner.js'
import { FLAT_ROOF_COPING_MM, streetFootprint, streetFootprintsOverlap, streetSiteBlocked, type collectStreetObstacles } from './street-obstacles.js'

type Footprint = ReturnType<typeof streetFootprint>
type Frontage = NonNullable<StreetLot['frontage']>
type RoofTone = Frontage['roofTone']
type Storeys = Frontage['storeys']
type Terrace = NonNullable<Frontage['terrace']>

const widthsMm = [3100, 3450, 3780, 4190, 4610]
const depthsMm = [4100, 4480, 4800, 5150, 5500]
const maxHousesPerSide = 32
const maxPlacementAttempts = 164
const wallHeightMm = 2950
const wallThicknessMm = 200
const maxOverhangMm = 210
const groupMarginMm = maxOverhangMm + FLAT_ROOF_COPING_MM + 18

const roofColors = new Map<string, readonly RoofTone[]>([
  ['fairytale-riverside', ['slate', 'clay', 'slate', 'plum', 'clay', 'teal', 'ochre']],
  ['cthulhu-investigation', ['slate', 'slate', 'sage', 'ochre', 'plum']],
  ['modern-urban', ['slate', 'slate', 'sage', 'ochre']],
  ['cyberpunk-industrial', ['slate', 'teal', 'slate', 'teal', 'ochre', 'plum']],
  ['ocean-archipelago', ['teal', 'teal', 'clay', 'ochre', 'sage', 'slate']],
])
const warmRoofColors: readonly RoofTone[] = ['clay', 'clay', 'clay', 'ochre', 'ochre']
const coolRoofColors: readonly RoofTone[] = ['slate', 'slate', 'slate', 'sage', 'sage', 'teal', 'teal', 'plum']
const fantasyWalls: readonly WallStyleKind[] = ['plaster-timber', 'plaster-timber', 'tavern-masonry', 'ruins-stone', 'timber-cabin']
const terraces: readonly Terrace[] = ['open', 'garden', 'stairs', 'planters']

function fantasyRoofTone(random: ReturnType<typeof createSeededRng>): RoofTone {
  const roll = random.int(0, 99)
  return roll < 30 ? 'clay' : roll < 60 ? 'ochre' : roll < 84 ? 'slate' : roll < 98 ? 'sage' : roll === 98 ? 'teal' : 'plum'
}

interface Row {
  spanMm: number
  polygons: PointMm[][]
  building: Footprint
  access: Footprint
}

function makeRow(
  deck: RoadDeck, startMm: number, side: StreetSide, widths: number[], depthMm: number, roadEdgeMm: number, frontMm: number,
): Row | undefined {
  const spanMm = widths.reduce((sum, width) => sum + width, 0)
  if (startMm + spanMm + 650 > deck.lengthMm) return
  const frame = roadFrame(deck, startMm + spanMm / 2, side)
  if (!frame) return
  // A long group may follow a shallow bend. A sharp corner starts another group.
  for (const distance of [startMm, startMm + spanMm / 4, startMm + spanMm * 0.75, startMm + spanMm]) {
    const point = roadPointAt(deck, distance)
    const delta = (point.x - frame.origin.x) * frame.normal.x + (point.y - frame.origin.y) * frame.normal.y
    if (Math.abs(delta) > 760) return
  }
  const building = streetFootprint(rectangle(frame, spanMm / 2 + groupMarginMm, frontMm - groupMarginMm, frontMm + depthMm + groupMarginMm))
  const access = streetFootprint(rectangle(frame, spanMm / 2 - 220, Math.max(0, roadEdgeMm - 760), frontMm + 8))
  let alongMm = -spanMm / 2
  const front = [roundPoint(at(frame, alongMm, frontMm))]
  for (const widthMm of widths) {
    alongMm += widthMm
    front.push(roundPoint(at(frame, alongMm, frontMm)))
  }
  const depth = roundPoint({ x: frame.normal.x * depthMm, y: frame.normal.y * depthMm })
  const back = front.map(({ x, y }) => ({ x: x + depth.x, y: y + depth.y }))
  const polygons = widths.map((_, i) => [front[i], front[i + 1], back[i + 1], back[i]])
  return { spanMm, polygons, building, access }
}

function roomWidthDepth(polygon: readonly PointMm[]) {
  const [a, b, , d] = polygon
  return {
    widthMm: wallLengthMm({ startMm: a, endMm: b }),
    depthMm: wallLengthMm({ startMm: a, endMm: d }),
  }
}

function reusablePin(
  lot: StreetLot, polygon: PointMm[], road: PathV2, before: boolean, after: boolean,
): lot is StreetLot & { frontage: Frontage } {
  const { room, roof, openings } = lot
  return !!lot.frontage && room.floorId === road.floorId && room.visibility === road.visibility && room.layerId === road.layerId
    && room.wallThicknessMm === wallThicknessMm && room.wallHeightMm === wallHeightMm
    && roof.overhangMm <= maxOverhangMm && roof.chimneyPositionMm === undefined
    && room.polygonMm.length === polygon.length && polygon.every(({ x, y }, i) => room.polygonMm[i].x === x && room.polygonMm[i].y === y)
    && openings.every(opening => !(before && opening.edgeIndex === 3) && !(after && opening.edgeIndex === 1))
}

function rowLots(
  row: Row, road: PathV2, side: StreetSide, rank: number, profile: StreetProfile, packId: string, options: StreetOptions,
  pins: ReadonlyMap<string, StreetLot>, initialLots: Map<string, StreetLot>,
): StreetLot[] {
  const offset = stableHash(`${road.id}:${side}`) ^ options.seed
  const quay = !!options.quayside
  const terraceAt = (i: number) => {
    const ordinal = ((offset >>> 0) + rank + i) % 7
    return profile.roofs[0] === 'flat' || ordinal === 1 || ordinal === 4 || (quay && ordinal === 0)
  }
  const groupAppearance = createSeededRng(offset ^ Math.imul(rank, 0x85ebca6b))
  const towerBays = row.polygons.flatMap((polygon, i) => {
    const { widthMm, depthMm } = roomWidthDepth(polygon)
    return terraceAt(i) || Math.min(widthMm, depthMm) < Math.max(widthMm, depthMm) * 0.86 ? [] : [i]
  })
  const fantasy = packId === 'fantasy-medieval'
  const storybook = packId === 'fairytale-riverside'
  const towerBay = (fantasy || storybook) && !quay && row.polygons.length > 1 && towerBays.length && groupAppearance.chance(storybook ? .82 : .56)
    ? groupAppearance.pick(towerBays) : -1
  const tallTower = towerBay >= 0 && groupAppearance.chance(0.19)
  const groupRoofColors = roofColors.get(packId)
  const heightRhythm = groupAppearance.int(0, 3)
  const wallStyles = fantasy ? fantasyWalls : profile.walls

  function drawLot(polygonMm: PointMm[], i: number, key: string, reroll: number): StreetLot & { frontage: Frontage } {
    const before = i > 0, after = i < row.polygons.length - 1
    const seed = (stableHash(key) ^ options.seed ^ Math.imul(reroll, 0x9e3779b1)) >>> 0
    const detail = createSeededRng(seed)
    const flat = terraceAt(i), tower = towerBay === i
    const rhythm = ((heightRhythm + i + reroll % 4) % 4 + 4) % 4
    const heights: readonly Storeys[] = quay ? [1, 2, 1, 1] : flat && packId === 'modern-urban' ? [2, 3, 4, 2]
      : flat ? [2, 1, 2, 1] : [2, 2, 1, 3]
    const storeys = tower ? (tallTower ? 4 : detail.chance(0.73) ? 3 : 2) : heights[rhythm]
    const colorFamily = ((offset >>> 0) + rank + i) % 5 < 2 ? warmRoofColors : coolRoofColors
    const roofTone = tower && storybook ? 'slate' : fantasy ? fantasyRoofTone(detail) : detail.pick(groupRoofColors ?? colorFamily)
    const material = fantasy ? roofTone === 'clay' || roofTone === 'ochre' ? 'terracotta' : roofTone === 'sage' ? 'wood-shingle' : 'slate'
      : detail.pick(profile.materials)
    const [a, b] = polygonMm
    const dx = b.x - a.x, dy = b.y - a.y
    const axis = Math.abs(dx) > Math.abs(dy) || (Math.abs(dx) === Math.abs(dy) && dx * dy > 0) ? 'x' : 'y'
    const wallStyle = tower && storybook ? 'ruins-stone' : detail.pick(wallStyles)
    const roof = {
      style: flat ? 'flat' : tower ? 'hip' : 'gable',
      material, overhangMm: detail.pick([110, 150, 180, maxOverhangMm]),
      pitchDeg: flat ? 0 : tower ? detail.int(58, 65) : detail.int(...profile.pitchDeg),
      ridgeAxis: flat || tower ? 'auto' : detail.chance(0.48) ? axis : axis === 'x' ? 'y' : 'x',
    } as const satisfies StreetLot['roof']
    return {
      key,
      frontage: { storeys, roofTone, facadeSeed: (seed ^ 0x5f356495) >>> 0 },
      facade: { seed: (seed ^ 0x391df311) >>> 0, weathering: detail.int(19, 78) / 100 },
      room: {
        floorId: road.floorId, ...(road.layerId !== undefined && { layerId: road.layerId }), visibility: road.visibility,
        name: detail.pick(profile.names), purpose: 'street-building', polygonMm, wallStyle, floorMaterial: profile.floor,
        wallHeightMm, wallThicknessMm,
      },
      roof,
      openings: lotOpenings(polygonMm, detail, { before, after }),
    }
  }

  const sites = row.polygons.map((polygonMm, i) => {
    const key = `${road.id}:${side}:row:${rank + i}`
    const pin = pins.get(key)
    if (pin && reusablePin(pin, polygonMm, road, i > 0, i < row.polygons.length - 1)) return { pin, initial: pin }
    const initial = drawLot(polygonMm, i, key, 0)
    initialLots.set(key, initial)
    return { initial }
  })
  const lots: StreetLot[] = []
  // Two claddings in the industrial pack share the same visible metal color.
  function wallColor(style?: WallStyleKind): WallStyleKind | undefined {
    if (packId === 'cyberpunk-industrial' && style === 'timber-cabin') return 'plaster-timber'
    if (packId === 'cyberpunk-industrial' && style === 'tavern-masonry') return 'ruins-stone'
    return style
  }

  for (const [i, { pin, initial }] of sites.entries()) {
    if (pin) {
      lots.push(pin)
      continue
    }
    const previous = lots[i - 1], next = sites[i + 1]
    const nextPin = next?.pin
    const fixedNeighbors = [previous, nextPin].filter((lot): lot is StreetLot => !!lot)
    const random = createSeededRng(stableHash(initial.key) ^ options.seed ^ 0x2313571d)
    const names = profile.names.filter(name => fixedNeighbors.every(lot => lot.room.name !== name))
    const name = names.find(value => value === initial.room.name) ?? random.pick(names)
    const variant = options.variants && Object.hasOwn(options.variants, initial.key) ? options.variants[initial.key] : 0
    const lot = Number.isSafeInteger(variant) && variant !== 0 ? drawLot(initial.room.polygonMm, i, initial.key, variant) : initial
    const frontage = { ...lot.frontage }
    let wallStyle = lot.room.wallStyle

    // Fantasy terraces may become gables after quota selection, so their walls also
    // need contrast. Original choices keep local rerolls independent of their neighbors.
    if (fantasy || previous?.roof.style === lot.roof.style || next?.initial.roof.style === lot.roof.style) {
      const colors = fixedNeighbors.filter(other => fantasy || other.roof.style === lot.roof.style).map(other => wallColor(other.room.wallStyle))
      const allowed = wallStyles.filter(style => !colors.includes(wallColor(style)))
      if (allowed.length) {
        wallStyle = allowed.find(style => style === initial.room.wallStyle) ?? random.pick(allowed)
      } else if (nextPin) {
        // A pin on each color can exhaust a narrow palette. Share the following pin's wall
        // color but keep its storey count distinct.
        wallStyle = wallStyles.find(style => wallColor(style) === wallColor(nextPin.room.wallStyle)) ?? wallStyle
        if (frontage.storeys === nextPin.frontage.storeys) frontage.storeys = frontage.storeys === 2 ? 1 : 2
      }
    }
    if (fantasy && lot.roof.style === 'flat') {
      const adjoining = previous?.roof.style === 'flat' || next?.initial.roof.style === 'flat'
      const preferred = adjoining ? i % 2 === 0 ? 'garden' : 'stairs' : random.pick(terraces)
      const used = fixedNeighbors.filter(other => other.roof.style === 'flat').map(other => other.frontage?.terrace ?? 'open')
      frontage.terrace = used.includes(preferred) ? random.pick(terraces.filter(terrace => !used.includes(terrace))) : preferred
    }
    lots.push({ ...lot, frontage, room: { ...lot.room, name, wallStyle } })
  }
  return lots
}

export function planTerracedStreet(
  road: PathV2, deck: RoadDeck, floorBounds: BoundsMm, obstacles: NonNullable<ReturnType<typeof collectStreetObstacles>>,
  profile: StreetProfile, packId: string, options: StreetOptions,
): StreetLot[] {
  const rows: Row[] = [], lots: StreetLot[] = []
  const pins = new Map(options.pinned?.map(lot => [lot.key, lot]))
  const initialLots = new Map<string, StreetLot>()
  const sides: readonly StreetSide[] = options.side === 'both' ? ['left', 'right'] : [options.side]
  const edgeMm = road.widthMm / 2 + roadEdgeWidthMm
  const minFrontMm = edgeMm + options.setbackMm + groupMarginMm + 55
  const intervalMm = Math.max(780, deck.lengthMm / maxPlacementAttempts)
  const quay = !!options.quayside
  let boundsMm = floorBounds

  function available(row: Row): boolean {
    if (streetSiteBlocked(row.building, row.access, obstacles) || rows.some(other =>
      streetFootprintsOverlap(row.building, other.building, 460)
      || streetFootprintsOverlap(row.access, other.building) || streetFootprintsOverlap(other.access, row.building))) return false
    const bounds = expandedBoundsMm(boundsMm, row.building.points.map(roundPoint))
    if (![bounds.x, bounds.y, bounds.width, bounds.height, bounds.x + bounds.width, bounds.y + bounds.height].every(Number.isSafeInteger)) return false
    boundsMm = bounds
    return true
  }

  for (const side of sides) {
    let cursorMm = 820, count = 0
    for (let attempt = 0; attempt < maxPlacementAttempts && count < maxHousesPerSide && cursorMm + widthsMm[0] < deck.lengthMm; attempt++) {
      const layout = createSeededRng(stableHash(`${road.id}:${side}:${count}`))
      const preferred = Math.min(maxHousesPerSide - count, layout.pick(quay ? [2, 2, 3] : [3, 4, 4, 5]))
      const depth = layout.pick(quay ? depthsMm.slice(0, 2) : depthsMm)
      const widths = Array.from({ length: preferred }, () => layout.pick(widthsMm))
      // Broader end bays make suitable corner houses. All bays retain the same party-wall depth.
      widths[0] = Math.min(5050, depth + layout.pick([-330, -180, 140]))
      const frontMm = minFrontMm + layout.pick([0, 120, 260, 390])
      let found: Row | undefined
      for (let size = preferred; size > 0 && !found; size--) {
        for (const compact of [false, true]) {
          const bays = widths.slice(0, size).map(width => compact ? Math.max(widthsMm[0], width - 850) : width)
          const row = makeRow(deck, cursorMm, side, bays, compact ? Math.min(depth, 4480) : depth, edgeMm, frontMm)
          if (row && available(row)) {
            found = row
            break
          }
        }
      }
      if (found) {
        rows.push(found)
        lots.push(...rowLots(found, road, side, count, profile, packId, options, pins, initialLots))
        count += found.polygons.length
        cursorMm += found.spanMm + layout.pick([1680, 1880, 2240, 2680])
      } else {
        cursorMm += intervalMm
      }
    }
  }
  if (packId !== 'fantasy-medieval' || profile.roofs[0] === 'flat') return lots

  const eligible = [...initialLots.values()]
  const maxFlat = Math.floor(eligible.length * 0.10)
  // Rank the original choices so a local reroll cannot move another home's terrace.
  const candidates = eligible.filter(lot => lot.roof.style === 'flat').sort((a, b) =>
    Number(b.frontage!.storeys <= 2) - Number(a.frontage!.storeys <= 2)
    || ((stableHash(a.key) ^ options.seed) >>> 0) - ((stableHash(b.key) ^ options.seed) >>> 0)
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const selected = new Set<string>(), selectedWalls = new Set<string>()
  const partyWalls = (lot: StreetLot) => [1, 3].map(index => {
    const points = lot.room.polygonMm
    return [points[index], points[(index + 1) % 4]].map(point => `${point.x},${point.y}`).sort().join('/')
  })
  for (const lot of candidates) {
    if (selected.size >= maxFlat) break
    const walls = partyWalls(lot)
    if (walls.some(wall => selectedWalls.has(wall))) continue
    selected.add(lot.key)
    walls.forEach(wall => selectedWalls.add(wall))
  }
  return lots.map<StreetLot>(lot => {
    if (!initialLots.has(lot.key) || lot.roof.style !== 'flat' || selected.has(lot.key)) return lot
    const frontage = { ...lot.frontage! }
    delete frontage.terrace
    const pitchDeg = createSeededRng(stableHash(lot.key) ^ options.seed ^ 0x4b13c59d).int(...profile.pitchDeg)
    return { ...lot, frontage, roof: { ...lot.roof, style: 'gable', pitchDeg } }
  })
}
