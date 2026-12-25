import polygonClipping, { type Polygon } from 'polygon-clipping'
import {
  cleanPointsMm, DISTRICT_SCENERY_NAMES, filterWorldForAudience, isFluidGuideInsideMm, isSimplePolygonMm, MAX_ESCARPMENT_GUIDE_POINTS,
  pointInPolygonMm, polygonAreaMm2, type BoundsMm, type DistrictMemberV2, type DistrictV2, type Id,
  type PointMm, type PropV2, type TerrainAreaV2, type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import { analyzeRegionHydrology } from '@sceneweave/terrain'
import { collectFillBlockers, FillClearance, propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { roundPoint } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

export function isEcologicalDistrict(kind: DistrictV2['kind']): kind is 'water' | 'farmland' | 'plateau' {
  return kind === 'water' || kind === 'farmland' || kind === 'plateau'
}

type Shape = ReturnType<typeof streetFootprint>
type Channel = { polygonMm: PointMm[]; centerlineMm?: PointMm[] }
const cross = (a: PointMm, b: PointMm) => a.x * b.y - a.y * b.x
const subtract = (a: PointMm, b: PointMm) => ({ x: a.x - b.x, y: a.y - b.y })
const translate = (a: PointMm, direction: PointMm, distance: number) =>
  ({ x: a.x + direction.x * distance, y: a.y + direction.y * distance })
const normal = (a: PointMm) => ({ x: -a.y, y: a.x })
const polygon = (ring: PointMm[]): Polygon => [ring.map(p => [p.x, p.y])]

/** Intervals of intersection with a line, in the units of its (unit) direction. */
function section(ring: PointMm[], origin: PointMm, direction: PointMm) {
  const cuts: number[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = subtract(ring[i], origin), b = subtract(ring[(i + 1) % ring.length], origin)
    const left = cross(direction, a), right = cross(direction, b)
    if ((left <= 0) === (right <= 0)) continue
    const edge = subtract(b, a)
    cuts.push(cross(a, edge) / cross(direction, edge))
  }
  cuts.sort((a, b) => a - b)
  return cuts.flatMap((start, i) => i % 2 ? [] : [{ start, end: cuts[i + 1] }])
}

function lake(ring: PointMm[], bounds: BoundsMm, seed: number): Channel | undefined {
  const rng = createSeededRng(seed)
  const directions = Array.from({ length: 32 }, (_, i) => {
    const angle = i * Math.PI / 16
    return { x: Math.cos(angle), y: Math.sin(angle) }
  })
  let best: { center: PointMm; diameter: number } | undefined
  for (let y = 1; y < 12; y++) for (let x = 1; x < 12; x++) {
    const center = { x: bounds.x + bounds.width * x / 12, y: bounds.y + bounds.height * y / 12 }
    if (!pointInPolygonMm(center, ring)) continue
    const lengths = directions.filter((_, i) => i % 4 === 0).map(direction =>
      section(ring, center, direction).find(({ start, end }) => start < 0 && end > 0)?.end ?? 0)
    const diameter = Math.min(...lengths)
    if (!best || diameter > best.diameter) best = { center, diameter }
  }
  if (!best) return
  const { center, diameter } = best
  const phase = rng.next() * Math.PI * 2
  const points = directions.map((direction, i) => {
    const toEdge = section(ring, center, direction).find(({ start, end }) => start < 0 && end > 0)?.end ?? diameter
    const radius = Math.min(toEdge * .80, diameter * 2.6) * (.82 + .095 * Math.sin(i * Math.PI / 8 + phase)
      + .068 * Math.cos(i * Math.PI / 4 - phase) + .042 * Math.sin(i * Math.PI * 3 / 8))
    return translate(center, direction, radius)
  })
  // Corner cutting rounds the projection of polygon vertices into sheltered coves.
  const shore = points.flatMap((p, i) => {
    const edge = subtract(points[(i + 1) % points.length], p)
    return [translate(p, edge, .22), translate(p, edge, .78)]
  })
  return { polygonMm: cleanPointsMm(shore, true) }
}

/** Choose the longest longitudinal lane, then follow its transverse space with two shallows. */
function river(ring: PointMm[], bounds: BoundsMm, direction: PointMm, seed: number): Channel | undefined {
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  const side = normal(direction)
  const extent = Math.max(...ring.map(point => Math.abs(cross(direction, subtract(point, center)))))
  const rng = createSeededRng(seed)
  const offsets = [0, -.24, .24, -.48, .48, -.7, .7, -.86, .86]
  const candidates = offsets.flatMap(offset => {
    const origin = translate(center, side, extent * offset)
    return section(ring, origin, direction).map(({ start, end }) => ({ origin, start, end, length: end - start }))
  }).sort((a, b) => b.length - a.length)
  const phase = rng.next() * Math.PI * 2
  for (const { origin, start, length } of candidates) {
    if (length < 8) continue
    const count = Math.max(16, Math.min(42, Math.ceil(length / 940)))
    const setback = Math.min(length * .095, 2250)
    const left: PointMm[] = [], right: PointMm[] = [], guide: PointMm[] = []
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const point = translate(origin, direction, start + setback + (length - 2 * setback) * t)
      const span = section(ring, point, side).find(s => s.start < 0 && s.end > 0)
      if (!span) break
      const half = Math.min((span.end - span.start) * .139, length * .15, 4300)
      const taper = .63 + .25 * Math.sin(Math.PI * t) + .10 * Math.cos(t * 16 + phase) + .12 * t
      const twist = t * Math.PI * 2.65 + phase + .44 * Math.sin(7 * t)
      const bend = (Math.sin(twist) + .22 * Math.sin(2 * twist - phase) + .08 * Math.cos(21 * t))
        * half * (1.15 - .14 * Math.cos(t * Math.PI * 2))
      const lateral = Math.min(span.end * .56, Math.max(span.start * .56, bend))
      const mid = translate(point, side, lateral)
      left.push(translate(point, side, Math.max(span.start * .89, lateral - half * taper)))
      right.push(translate(point, side, Math.min(span.end * .89, lateral + half * taper * (.9 + .13 * Math.sin(13 * t)))))
      guide.push(roundPoint(mid))
    }
    if (guide.length !== count + 1) continue
    // Round both ends of the water without extending the directional guide beyond the shore.
    const cap = (end: number) => {
      const a = left[end], b = right[end]
      const radial = subtract(b, a)
      const reach = Math.min(.85 * setback, .56 * Math.hypot(radial.x, radial.y))
      return Array.from({ length: 7 }, (_, i) => {
        const theta = (end ? i + 1 : 7 - i) * Math.PI / 8
        return translate(translate(a, radial, (1 - Math.cos(theta)) / 2), direction,
          (end ? 1 : -1) * reach * Math.sin(theta))
      })
    }
    const polygonMm = cleanPointsMm([...left, ...cap(count), ...right.slice().reverse(), ...cap(0)], true)
    const centerlineMm = cleanPointsMm(guide, false)
    if (isSimplePolygonMm(polygonMm) && isFluidGuideInsideMm(centerlineMm, polygonMm)) return { polygonMm, centerlineMm }
  }
}

function keepWaterInside(
  channel: Channel, ring: PointMm[], view: WorldViewV2, direction: PointMm,
): Channel | undefined {
  const roofs = new Map(view.buildings.map(b => [b.id, b.roof]))
  const waterShape = streetFootprint(channel.polygonMm)
  const obstacles = view.rooms.flatMap(room => {
    const gap = Math.max(350, (room.frontage?.roof ?? roofs.get(room.buildingId ?? ''))?.overhangMm ?? 0)
    const footprint = streetFootprint(room.polygonMm)
    if (!streetFootprintsOverlap(waterShape, footprint, gap)) return []
    const { minX, minY, maxX, maxY } = footprint.bounds
    return [polygon([{ x: minX - gap, y: minY - gap }, { x: maxX + gap, y: minY - gap },
      { x: maxX + gap, y: maxY + gap }, { x: minX - gap, y: maxY + gap }])]
  })
  const wet = polygonClipping.intersection(polygon(channel.polygonMm), polygon(ring))
  const clipped = obstacles.length ? polygonClipping.difference(wet, ...obstacles) : wet
  // A terrain area has one ring. Open a narrow shoreline inlet to a land
  // island when a building is entirely enclosed by water.
  const opened = clipped.flatMap(piece => {
    const [outer, ...holes] = piece
    if (!holes.length) return [piece]
    const outerRing = outer.map(([x, y]) => ({ x, y }))
    const { minX, maxX, minY, maxY } = streetFootprint(outerRing).bounds
    const inlets: Polygon[] = holes.map(hole => {
      const [x, y] = hole[0]
      const exits = [
        { distance: x - minX, x: minX - 1, y },
        { distance: maxX - x, x: maxX + 1, y },
        { distance: y - minY, x, y: minY - 1 },
        { distance: maxY - y, x, y: maxY + 1 },
      ]
      const exit = exits.sort((a, b) => a.distance - b.distance)[0]
      const left = Math.min(x, exit.x) - 140, right = Math.max(x, exit.x) + 140
      const top = Math.min(y, exit.y) - 140, bottom = Math.max(y, exit.y) + 140
      return polygon([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }])
    })
    return polygonClipping.difference(piece, ...inlets)
  })
  const pieces = opened.filter(p => p.length === 1)
    .map(([outer]) => cleanPointsMm(outer.map(([x, y]) => ({ x, y })), true))
    .filter(p => isSimplePolygonMm(p)).sort((a, b) => polygonAreaMm2(b) - polygonAreaMm2(a))
  for (const polygonMm of pieces) {
    if (!channel.centerlineMm) return { polygonMm }
    if (isFluidGuideInsideMm(channel.centerlineMm, polygonMm)) return { polygonMm, centerlineMm: channel.centerlineMm }
    // Keep a connected reach when a building crosses the guide. The upstream
    // orientation still comes from the hydrology sample.
    for (const point of channel.centerlineMm) {
      const span = section(polygonMm, point, direction).find(s => s.start < 0 && s.end > 0)
      if (!span) continue
      const guard = Math.min(300, (span.end - span.start) * .1)
      const line = [roundPoint(translate(point, direction, span.start + guard)), roundPoint(point),
        roundPoint(translate(point, direction, span.end - guard))]
      const centerlineMm = cleanPointsMm(line, false)
      if (isFluidGuideInsideMm(centerlineMm, polygonMm)) return { polygonMm, centerlineMm }
    }
  }
}

const scenery = {
  'willow-tree': ['岸柳', 2120, 1970, 4050],
  shrub: ['灌木丛', 940, 790, 970],
  boulder: [DISTRICT_SCENERY_NAMES.boulder, 1180, 1010, 740],
  'pine-tree': ['青松', 2300, 2200, 5200],
  'hay-bale': [DISTRICT_SCENERY_NAMES['hay-bale'], 1460, 1100, 960],
  'grain-sack': [DISTRICT_SCENERY_NAMES['grain-sack'], 800, 730, 740],
  handcart: [DISTRICT_SCENERY_NAMES.handcart, 1740, 1050, 980],
  'wooden-fence': [DISTRICT_SCENERY_NAMES['wooden-fence'], 2000, 420, 1050],
} as const
type Scenery = keyof typeof scenery
type Fits = (shape: Shape, inset?: number) => boolean

function sampleBorder(ring: PointMm[], spacing: number) {
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return { a, b, length: Math.hypot(b.x - a.x, b.y - a.y) }
  })
  const perimeter = edges.reduce((length, edge) => length + edge.length, 0)
  const pitch = Math.max(spacing, perimeter / 384)
  return edges.flatMap(({ a, b, length }) => {
    if (length < 1) return []
    const count = Math.max(1, Math.round(length / pitch))
    const direction = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
    return Array.from({ length: count }, (_, i) => ({
      position: translate(a, direction, (i + .5) * length / count),
      direction, length: length / count,
    }))
  })
}

function positiveWinding(ring: PointMm[]) {
  const origin = ring[0]
  return ring.reduce((sum, p, i) => sum + cross(subtract(p, origin), subtract(ring[(i + 1) % ring.length], origin)), 0) > 0
}

function escarpmentGuide(ring: PointMm[]) {
  const clean = cleanPointsMm(ring, true)
  if (clean.length <= MAX_ESCARPMENT_GUIDE_POINTS) return clean
  const reduced = Array.from({ length: MAX_ESCARPMENT_GUIDE_POINTS }, (_, i) =>
    clean[Math.floor(i * clean.length / MAX_ESCARPMENT_GUIDE_POINTS)])
  if (!isSimplePolygonMm(reduced)) throw new Error('请简化高台轮廓。')
  return reduced
}

export function growEcologicalDistrict(
  doc: WorldDocumentV2, district: DistrictV2, area: TerrainAreaV2, bounds: BoundsMm, fits: Fits,
  allocate: (kind: string) => Id, previous: ReadonlyMap<string, DistrictMemberV2>,
  propsPackId: string, surfacesPackId: string,
) {
  const { kind, density, seed, members } = district
  if (!isEcologicalDistrict(kind)) return doc
  const { floorId, layerId, spaceId, visibility, polygonMm } = area
  const scope = { floorId, layerId, spaceId, visibility }
  const view = filterWorldForAudience(doc, visibility === 'public' ? 'player' : 'gm', floorId)
  const hydrology = analyzeRegionHydrology(view, polygonMm, area.id)
  // Resolve obstacles against the player projection before generating any public geometry.
  const blockers = collectFillBlockers(doc, floorId, 4000, undefined, undefined, 0, { publicOnly: visibility === 'public' })
  if (!blockers) throw new Error('地区的障碍物过多，请分区编辑。')
  const used = new Set(members.map(member => member.slot))
  const bind = (role: string, index: number, type: 'terrain' | 'escarpment' | 'prop' | 'path') => {
    const slot = 'eco:' + kind + ':' + role + ':' + index
    if (used.has(slot)) return
    const entityId = previous.get(slot)?.entityId ?? allocate(type)
    used.add(slot)
    members.push({ kind: type, slot, entityId })
    return entityId
  }
  const rng = createSeededRng(seed)
  const accepted = new FillClearance(4000)
  const props: PropV2[] = []
  const terrainAreas = [...doc.terrainAreas]
  const escarpments = [...doc.escarpments ?? []]
  let elevationMm = hydrology.baseMm
  const decoration = (category: Scenery, index: number, position: PointMm, rotationDeg: number, inset: number, fenceWidth?: number) => {
    const [name, width, depth, height] = scenery[category]
    const positionMm = roundPoint(position)
    const sizeMm = { width: fenceWidth ?? width, depth, height }
    const shape = propFootprint(positionMm, sizeMm.width, depth, rotationDeg)
    if (!fits(shape, inset) || accepted.blocks(shape, category === 'wooden-fence' ? 15 : 200) || blockers.blocks(shape, 100)) return
    const id = bind(category, index, 'prop')
    if (!id) return
    accepted.add(shape)
    const tree = category === 'pine-tree' || category === 'willow-tree'
    props.push({ ...scope, id, category, name, nameOrigin: 'generated', positionMm, rotationDeg, sizeMm,
      ...(visibility === 'public' && { publicBackdrop: true, isDecoration: true }),
      // Plateau props have an absolute landing. River banks instead follow the local heightfield.
      ...(kind === 'plateau' ? { elevationMm, supportElevationMm: elevationMm } : { elevationMm: view.floor.elevationMm }),
      modelSeed: rng.int(1, 100), layer: tree ? 'canopy' : 'object', ...(tree && { volumeKind: 'tree' }),
      ...(propsPackId !== doc.packId && { packId: propsPackId }) })
  }
  const terrain = (role: string, data: Pick<TerrainAreaV2, 'kind' | 'material' | 'polygonMm' | 'elevationMm' | 'fluid' | 'autoCrossings' | 'furrowAngleDeg'>) => {
    const id = bind(role, 0, 'terrain')
    if (!id) return
    terrainAreas.push({ ...scope, ...data, id, priority: area.priority + 1,
      ...(surfacesPackId !== doc.packId && { packId: surfacesPackId }) })
    return id
  }
  if (kind === 'water') {
    // A reserved slot can be a manual deletion or a hand-edited shore.
    // Only the latter still has a visible ring for the shore decorations.
    const reserved = members.find(m => m.slot === 'eco:water:surface:0')
    let water: Channel | undefined
    if (reserved) {
      water = view.terrainAreas.find(a => a.id === reserved.entityId && a.kind === 'water')
      if (!water) return doc
    } else {
      const useRiver = district.waterForm === 'river' || (district.waterForm !== 'lake' && hydrology.form === 'river')
      const draft = useRiver ? river(polygonMm, bounds, hydrology.direction, seed) : lake(polygonMm, bounds, seed)
      water = draft && keepWaterInside(draft, polygonMm, view, hydrology.direction)
      if (!water) throw new Error('分区内没有足够的空地生成水域，请扩大边界或避开建筑。')
      const depthMm = water.centerlineMm ? 660 : 900
      const surfaceElevationMm = elevationMm - 100
      terrain('surface', { kind: 'water', autoCrossings: true, material: 'water-stream', polygonMm: water.polygonMm, elevationMm: surfaceElevationMm - depthMm,
        fluid: { liquid: 'water', mode: useRiver ? 'river' : 'still', bank: 'auto', surfaceElevationMm, depthMm,
          ...(water.centerlineMm && { centerlineMm: water.centerlineMm }), seed: seed >>> 0, decorationDensity: density / 100, styleVersion: 1 } })
    }
    // Shore props clear the full road deck and the newly generated water.
    blockers.add(streetFootprint(water.polygonMm), 100)
    const outwardSign = positiveWinding(water.polygonMm) ? -1 : 1
    // Establish the canopy first, then tuck smaller stones and shrubs into clear gaps.
    const shore = sampleBorder(water.polygonMm, 2500)
    for (const [i, { position, direction }] of shore.entries()) {
      if (!rng.chance(.42 * density / 100)) continue
      const at = translate(position, normal(direction), outwardSign * rng.int(1510, 1910))
      decoration('willow-tree', i, at, rng.int(0, 359), 70)
    }
    for (const [i, { position, direction }] of shore.entries()) {
      if (!rng.chance(.7 * density / 100)) continue
      const category = rng.chance(.52) ? 'shrub' : 'boulder'
      const at = translate(position, normal(direction), outwardSign * rng.int(950, 1440))
      decoration(category, i, at, rng.int(0, 359), 80)
    }
  } else if (kind === 'farmland') {
    const furrowAngleDeg = Math.atan2(hydrology.axis.y, hydrology.axis.x) * 180 / Math.PI
    terrain('surface', { kind: 'ground', material: 'ground-loam', polygonMm, elevationMm, furrowAngleDeg })
    const inwardSign = positiveWinding(polygonMm) ? 1 : -1
    sampleBorder(polygonMm, 2000).forEach(({ position, direction, length }, i) => {
      const inward = normal(direction)
      const rotation = Math.atan2(direction.y, direction.x) * 180 / Math.PI
      if (length >= 500) decoration('wooden-fence', i, translate(position, inward, inwardSign * 425),
        rotation, 100, Math.round(length * .96))
      if (i % 3 === 1 && rng.chance(density / 100)) {
        decoration(rng.pick(['hay-bale', 'grain-sack', 'handcart', 'shrub'] as const),
          i, translate(position, inward, inwardSign * rng.int(1420, 1750)), rotation, 500)
      }
    })
    for (const [i, vertex] of polygonMm.entries()) {
      if (!rng.chance(density / 100)) continue
      const dx = bounds.x + bounds.width / 2 - vertex.x, dy = bounds.y + bounds.height / 2 - vertex.y
      const length = Math.hypot(dx, dy)
      if (length) decoration('shrub', 10_000 + i, translate(vertex, { x: dx / length, y: dy / length }, 1150), rng.int(0, 359), 180)
    }
  } else {
    elevationMm += district.plateauHeightMm ?? 2200
    const guideMm = escarpmentGuide(polygonMm)
    terrain('surface', { kind: 'ground', material: 'ground-rock', polygonMm: guideMm, elevationMm })
    const id = bind('cliff', 0, 'escarpment')
    if (id) escarpments.push({ ...scope, id, guideMm, closed: true, highSide: positiveWinding(guideMm) ? 'right' : 'left',
      stations: [{ distanceMm: 0, bottomElevationMm: hydrology.baseMm, topElevationMm: elevationMm }], seed: seed >>> 0 })
    const count = Math.min(420, Math.ceil(polygonAreaMm2(guideMm) / 9_000_000 * density / 100))
    for (let i = 0; i < count; i++) {
      decoration(rng.pick(['boulder', 'shrub', 'pine-tree'] as const), i,
        { x: bounds.x + rng.next() * bounds.width, y: bounds.y + rng.next() * bounds.height }, rng.int(0, 359), 900)
    }
  }
  return { ...doc, terrainAreas, props: [...doc.props, ...props], ...(escarpments.length && { escarpments }) }
}
