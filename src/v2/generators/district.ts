import {
  createWorldIdAllocator, expandedBoundsMm, FILL_MODEL_SEEDS, insertBuildingStamp, isLayerLocked, isSimplePolygonMm,
  measurePathDeckMm, pointInPolygonMm, removeRoomFromTopology, resolveDistrictGenerationPack, sameJsonValue, worldEntityIds,
  type BoundsMm, type DistrictEdit, type DistrictMemberV2, type DistrictV2, type Id, type PathV2, type PointMm,
  type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { collectFillBlockers, FillClearance, propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { roadPointAt, stableHash, roundPoint } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'
import { planStreet, TARGET_SPACING_MM } from './street-planner.js'
import { adoptStreet, growPattern, installStreetPattern, retainStreet } from './street-pattern.js'

export function districtBounds(polygon: PointMm[]): BoundsMm {
  const { minX: x, minY: y, maxX, maxY } = streetFootprint(polygon).bounds
  return { x, y, width: maxX - x, height: maxY - y }
}

export function resizeDistrict(polygon: PointMm[], bounds: BoundsMm) {
  const old = districtBounds(polygon)
  return polygon.map(p => roundPoint({
    x: bounds.x + (p.x - old.x) * bounds.width / old.width,
    y: bounds.y + (p.y - old.y) * bounds.height / old.height,
  }))
}

function boundary(ring: PointMm[]) {
  const index = new FillClearance(4000)
  ring.forEach((p, i) => index.add(streetFootprint([p, ring[(i + 1) % ring.length]])))
  return (shape: ReturnType<typeof streetFootprint>, inset = 0) =>
    pointInPolygonMm(shape.points[0], ring) && !index.blocks(shape, inset)
}

function extendStreet(road: PathV2, old: BoundsMm, bounds: BoundsMm, area: TerrainAreaV2, doc: WorldDocumentV2) {
  const points = road.centerlineMm
  const end = (a: PointMm, b: PointMm) => {
    const dx = a.x - b.x, dy = a.y - b.y
    const tx = dx ? (bounds.x + (dx > 0 ? bounds.width : 0) - a.x) / dx : Infinity
    const ty = dy ? (bounds.y + (dy > 0 ? bounds.height : 0) - a.y) / dy : Infinity
    const t = Math.min(tx, ty)
    if (t <= 0 || !Number.isFinite(t)) return a
    const target = roundPoint({ x: a.x + dx * t, y: a.y + dy * t })
    const grew = tx <= ty ? (dx > 0 ? target.x > old.x + old.width : target.x < old.x)
      : (dy > 0 ? target.y > old.y + old.height : target.y < old.y)
    if (!grew) return a
    const segment = streetFootprint([a, target])
    const blocked = (ring: PointMm[]) => streetFootprintsOverlap(segment, streetFootprint(ring), road.widthMm / 2 + 100)
    if (doc.terrainAreas.some(w => w.floorId === area.floorId && w.kind === 'water' && blocked(w.polygonMm))
      || doc.rooms.some(r => r.floorId === area.floorId && blocked(r.polygonMm))) return a
    return target
  }
  return { ...road, centerlineMm: [end(points[0], points[1]), ...points.slice(1, -1), end(points.at(-1)!, points.at(-2)!)] }
}

function makeRoad(area: TerrainAreaV2, id: Id, bounds: BoundsMm, packId?: string): PathV2 {
  const { x, y, width, height } = bounds
  const center = roundPoint({ x: x + width / 2, y: y + height / 2 })
  const centerlineMm = width >= height ? [{ x, y: center.y }, { x: x + width, y: center.y }]
    : [{ x: center.x, y }, { x: center.x, y: y + height }]
  return { id, centerlineMm, floorId: area.floorId, layerId: area.layerId, kind: 'road', widthMm: 2600,
    ...(packId ? { packId } : {}),
    material: 'path-cobble', elevationMm: area.elevationMm, visibility: area.visibility }
}

function stationOrigin(road: PathV2, anchor = road.centerlineMm[0]) {
  const [start, next] = road.centerlineMm
  const dx = next.x - start.x, dy = next.y - start.y
  return Math.round(((anchor.x - start.x) * dx + (anchor.y - start.y) * dy) / Math.hypot(dx, dy))
}

function unchangedFrontage(previous: PathV2 | undefined, road: PathV2 | undefined, anchor?: PointMm) {
  if (!previous || !road) return () => true
  const before = measurePathDeckMm(previous), after = measurePathDeckMm(road)
  if (!before || !after || road.widthMm !== previous.widthMm) return () => false
  const from = stationOrigin(previous, anchor), to = stationOrigin(road, anchor)
  return (slot: string) => {
    const along = (Number(slot.split(':')[2]) + .5) * TARGET_SPACING_MM
    return [-3000, 0, 3000].every(offset => {
      const a = roadPointAt(before, from + along + offset), b = roadPointAt(after, to + along + offset)
      return Math.hypot(a.x - b.x, a.y - b.y) < 1
    })
  }
}

function growStreet(
  doc: WorldDocumentV2, district: DistrictV2, road: PathV2, area: TerrainAreaV2, fits: ReturnType<typeof boundary>, reserved: ReadonlySet<Id>,
  packId: string,
) {
  const deck = measurePathDeckMm(road)
  if (!deck) throw new Error('请选择有足够长度的道路。')
  const originMm = stationOrigin(road, district.roadAnchorMm)
  const minStation = Math.floor(-originMm / TARGET_SPACING_MM)
  const maxStation = Math.floor((deck.lengthMm - originMm) / TARGET_SPACING_MM)
  if (maxStation - minStation >= 256) throw new Error('这条街超过 256 个地块，请分段规划。')
  const planningDoc = packId === doc.packId ? doc : { ...doc, packId }
  const lots = planStreet(planningDoc, road.id, {
    layout: 'detached', seed: district.seed, side: district.side, setbackMm: 900,
    district: { originMm, minStation, maxStation },
  })
  const used = new Set(district.members.map(member => member.slot))
  for (const lot of lots) {
    const slot = 'home' + lot.key.slice(road.id.length)
    if (used.has(slot) || !fits(streetFootprint(lot.room.polygonMm), lot.roof.overhangMm + 150)) continue
    const room = { ...lot.room, layerId: area.layerId, visibility: area.visibility, elevationMm: area.elevationMm, purpose: 'district-exterior',
      ...(packId === doc.packId ? {} : { packId }) }
    const placed = insertBuildingStamp(doc, { ...lot, room }, reserved, new Set())
    if (!placed) continue
    doc = placed.doc
    for (const wall of doc.walls) if (wall.roomIds.includes(placed.roomId)) {
      for (const opening of wall.openings) if (opening.kind === 'door') opening.locked = true
    }
    district.members.push({ slot, kind: 'room', entityId: placed.roomId })
  }
  return doc
}

const plants = {
  'pine-tree': ['针叶松树', 2300, 2200, 5200], 'broadleaf-tree': ['阔叶乔木', 3500, 3200, 5600],
  'grass-tuft': ['野草簇', 440, 380, 260], 'flower-patch': ['野花小簇', 620, 480, 310], fern: ['林下蕨丛', 700, 650, 460],
} as const

function growPlants(
  doc: WorldDocumentV2, district: DistrictV2, area: TerrainAreaV2, bounds: BoundsMm, fits: ReturnType<typeof boundary>,
  previous: Map<string, PropV2>, allocate: (kind: string) => string, packId: string,
) {
  const { anchorMm: origin, seed, density, kind } = district
  if (!density) return doc
  const obstacles = collectFillBlockers(doc, area.floorId, 4000)
  if (!obstacles) throw new Error('这片地区的障碍物过多，请分区编辑。')
  const blocked = new Set(district.members.map(member => member.slot))
  const candidateIndex = new FillClearance(4000)
  const output: PropV2[] = []
  const storey = doc.floors.find(f => f.id === area.floorId)!
  // Compete against a fixed neighbourhood before clipping. Changing the border never changes an interior draw.
  for (const canopy of [true, false]) {
    const pitch = canopy ? 5600 : 3200
    const left = Math.floor((bounds.x - origin.x) / pitch) - 1
    const top = Math.floor((bounds.y - origin.y) / pitch) - 1
    const right = Math.floor((bounds.x + bounds.width - origin.x) / pitch) + 1
    const bottom = Math.floor((bounds.y + bounds.height - origin.y) / pitch) + 1
    const cells = (right - left + 1) * (bottom - top + 1)
    if (!Number.isSafeInteger(cells) || cells > 24000) throw new Error('地区太大，请分成较小的地块。')
    const candidates = []
    for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
      const slot = (canopy ? 'tree:' : 'plant:') + x + ':' + y
      const rng = createSeededRng(stableHash(slot) ^ seed)
      const limit = canopy ? (kind === 'forest' ? 1 : kind === 'village' ? 0.72 : 0.15) : 1
      if (!rng.chance(limit * density / 100)) continue
      const category = canopy ? rng.pick(['pine-tree', 'broadleaf-tree'] as const)
        : rng.pick(['grass-tuft', 'grass-tuft', 'flower-patch', 'fern'] as const)
      const [name, width, depth, height] = plants[category]
      const positionMm = { x: origin.x + x * pitch + rng.int(0, pitch - 1), y: origin.y + y * pitch + rng.int(0, pitch - 1) }
      const scale = rng.int(70, 110) / 100, rotationDeg = rng.int(0, 359)
      const shape = propFootprint(positionMm, width * scale, depth * scale, rotationDeg)
      const data: Omit<PropV2, 'id'> = {
        name, category, sizeMm: { width, depth, height }, positionMm, scale, rotationDeg, modelSeed: rng.pick(FILL_MODEL_SEEDS),
        floorId: area.floorId, layerId: area.layerId, visibility: area.visibility,
        elevationMm: storey.heightfield ? storey.elevationMm : area.elevationMm,
        ...(packId === doc.packId ? {} : { packId }),
        ...(canopy ? { layer: 'canopy', volumeKind: 'tree' } : { layer: 'ground', isDecoration: true }),
      }
      candidates.push({ slot, shape, data, rank: rng.next() })
    }
    candidates.sort((a, b) => a.rank - b.rank || (a.slot < b.slot ? -1 : 1))
    for (const { slot, shape, data } of candidates) {
      const overlaps = candidateIndex.blocks(shape, 550)
      candidateIndex.add(shape)
      if (overlaps || blocked.has(slot) || !fits(shape) || obstacles.blocks(shape, 120)) continue
      const old = previous.get(slot)
      const prop = { id: old?.id ?? allocate('prop'), ...data }
      output.push(old && sameJsonValue(old, prop) ? old : prop)
      district.members.push({ kind: 'prop', slot, entityId: prop.id })
      if (output.length > 10000) throw new Error('自动填充超过 10,000 件，请降低密度或缩小地区。')
    }
  }
  return { ...doc, props: [...doc.props, ...output] }
}

/** A preview is an immutable proposal. Only WorldStore commits it and records the undo step. */
export function planDistrict(
  before: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id> = new Set(),
  linkedRooms: ReadonlySet<Id> = new Set(),
): WorldDocumentV2 {
  const index = before.terrainAreas.findIndex(a => a.id === edit.areaId && a.kind === 'ground')
  const source = before.terrainAreas[index]
  if (!source || isLayerLocked(before, source.layerId)) throw new Error('请选择未锁定的地面。')
  const prior = before.districts?.find(d => d.areaId === source.id)
  const area = { ...source, polygonMm: edit.polygonMm ?? source.polygonMm }
  if (area.polygonMm.length > 2048 || !isSimplePolygonMm(area.polygonMm)) throw new Error('请使用无自交的简单地块。')
  if (!Number.isSafeInteger(edit.seed) || !Number.isInteger(edit.density) || edit.density < 0 || edit.density > 100) {
    throw new Error('请检查种子和密度。')
  }
  const fits = boundary(area.polygonMm)
  const bounds = districtBounds(area.polygonMm)
  const allocate = createWorldIdAllocator(before, reserved)
  const floorId = area.floorId
  const floors = before.floors.map(floor => floor.id === floorId
    ? { ...floor, boundsMm: expandedBoundsMm(floor.boundsMm, area.polygonMm) } : floor)
  let doc = { ...before, floors, terrainAreas: before.terrainAreas.with(index, area) }
  const district: DistrictV2 = {
    floorId, areaId: area.id, anchorMm: prior?.anchorMm ?? { x: bounds.x, y: bounds.y },
    seed: edit.seed, density: edit.density, kind: edit.kind, side: edit.side, members: [],
    ...(prior?.generationPacks ? { generationPacks: prior.generationPacks } : {}),
  }
  const buildingsPackId = resolveDistrictGenerationPack(district, 'buildings', doc.packId)
  const propsPackId = resolveDistrictGenerationPack(district, 'props', doc.packId)
  const surfacesPackId = resolveDistrictGenerationPack(district, 'surfaces', doc.packId)
  let road: PathV2 | undefined
  if (edit.kind === 'village') {
    if (edit.pattern) {
      const { pattern, assets } = installStreetPattern(doc, edit, allocate)
      district.pattern = pattern
      doc = { ...doc, assets }
    }
    const path = before.paths.find(p => p.id === edit.roadId)
    if (edit.roadId && (!path || path.kind !== 'road' || path.floorId !== floorId || isLayerLocked(doc, path.layerId)
      || (area.visibility === 'public' && path.visibility === 'gm'))) throw new Error('请选择同层可用的道路。')
    road = path ? edit.extendRoad ? extendStreet(path, districtBounds(source.polygonMm), bounds, area, doc) : path
      : makeRoad(area, allocate('path'), bounds, surfacesPackId === doc.packId ? undefined : surfacesPackId)
    if (!path && district.pattern) {
      road.widthMm = district.pattern.roadWidthMm
      road.material = district.pattern.roadMaterial
    }
    district.roadId = road.id
    district.roadAnchorMm = prior?.roadId === road.id ? prior.roadAnchorMm ?? road.centerlineMm[0] : road.centerlineMm[0]
    if (district.pattern && path && edit.sourceStreet?.roadId === path.id) {
      district.roadAnchorMm = edit.sourceStreet.anchorMm
      district.members = adoptStreet(doc, district, district.pattern, edit.sourceStreet)
    }
    doc = { ...doc, paths: path ? doc.paths.with(doc.paths.indexOf(path), road) : [...doc.paths, road] }
  }

  // "Only on this map" also protects objects previously managed by the old district.
  const keep = new Set(district.pattern && edit.sourceStreet?.roadId === road?.id ? edit.sourceStreet?.keepIds : undefined)
  const previousDistrict = prior && keep.size ? { ...prior, members: prior.members.map(m =>
    m.entityId && keep.has(m.entityId) ? { ...m, pinned: true } : m) } : prior
  if (previousDistrict) doc = retainStreet(doc, previousDistrict, district, edit, fits, linkedRooms)
  const props = new Map(doc.props.map(p => [p.id, p]))
  const rooms = new Map(doc.rooms.map(r => [r.id, r]))
  const previous = new Map<string, PropV2>()
  const detached = new Set<string>()
  const retained: DistrictMemberV2[] = [...district.members]
  const adopted = new Set(retained.map(m => m.entityId))
  const sameFront = unchangedFrontage(edit.previousRoad, road, district.roadAnchorMm)
  for (const member of previousDistrict?.members ?? []) {
    const id = member.entityId
    if (member.slot.startsWith('street:') || (id && adopted.has(id))) continue
    if (!id || member.pinned || linkedRooms.has(id)) {
      retained.push(id && linkedRooms.has(id) ? { ...member, pinned: true } : member)
      continue
    }
    if (member.kind === 'prop') {
      const prop = props.get(id)
      if (prop && !isLayerLocked(doc, prop.layerId)) {
        previous.set(member.slot, prop)
        detached.add(id)
      } else retained.push(member)
    } else {
      const room = rooms.get(id)
      if (!room) continue
      const keep = room.purpose !== 'district-exterior' || isLayerLocked(doc, room.layerId)
        || doc.walls.some(w => w.roomIds.includes(id) && w.roomIds.length > 1)
        || [...doc.props, ...doc.lights].some(o => o.roomId === id || (o.floorId === floorId && pointInPolygonMm(o.positionMm, room.polygonMm)))
      if (keep) retained.push({ ...member, pinned: true })
      else if (!district.pattern && road && prior?.roadId === road.id && prior.seed === edit.seed && sameFront(member.slot)
        && fits(streetFootprint(room.polygonMm), (room.frontage?.roof.overhangMm ?? 0) + 150)
        && (edit.side === 'both' || member.slot.startsWith('home:' + edit.side + ':'))) retained.push(member)
      else doc = removeRoomFromTopology(doc, id)
    }
  }
  district.members = retained
  doc = { ...doc, props: doc.props.filter(p => !detached.has(p.id)) }
  if (road) {
    const occupied = new Set([...reserved, ...worldEntityIds(before)])
    doc = district.pattern
      ? growPattern(doc, district, road, area, fits, stationOrigin(road, district.roadAnchorMm), occupied, allocate,
        buildingsPackId, propsPackId, surfacesPackId)
      : growStreet(doc, district, road, area, fits, occupied, buildingsPackId)
  }
  doc = growPlants(doc, district, area, bounds, fits, previous, allocate, propsPackId)
  // Keep the draw order of pre-existing props, including hand-placed additions and edited trees.
  const priorOrder = new Map(before.props.map((p, i) => [p.id, i]))
  doc.props = doc.props.toSorted((a, b) => (priorOrder.get(a.id) ?? priorOrder.size) - (priorOrder.get(b.id) ?? priorOrder.size))
  district.members.sort((a, b) => a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0)
  const districts = prior ? before.districts!.map(d => d === prior ? district : d) : [...before.districts ?? [], district]
  return { ...doc, districts }
}
