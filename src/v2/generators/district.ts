import polygonClipping, { type Polygon } from 'polygon-clipping'
import {
  createWorldIdAllocator, districtForestRole, districtGround, pinMember, seamIntact, expandedBoundsMm, FILL_MODEL_SEEDS, filterWorldForAudience, insertBuildingStamp, isLayerLocked, isSimplePolygonMm,
  measurePathDeckMm, pointInPolygonMm, removeRoomFromTopology, resolveDistrictGenerationPack, sameJsonValue, worldEntityIds,
  type BoundsMm, type DistrictEdit, type DistrictMemberV2, type DistrictV2, type Id, type PathV2, type PointMm,
  type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { growEcologicalDistrict, isEcologicalDistrict } from './district-ecology.js'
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

/** Street and pattern planners accept a document. Only use this projection as their scratch space. */
function streetSource(doc: WorldDocumentV2, area: TerrainAreaV2): WorldDocumentV2 {
  if (area.visibility !== 'public') return doc
  const view = filterWorldForAudience(doc, 'player', area.floorId)
  return {
    ...doc, floors: [view.floor], rooms: view.rooms, buildings: view.buildings, walls: view.walls,
    paths: view.paths, terrainAreas: view.terrainAreas, props: view.props, lights: view.lights,
    excavations: view.excavations, enclosures: view.enclosures,
    privacyMasks: view.privacyMasks.map(({ id, floorId, outerMm }) =>
      ({ id, floorId, polygonMm: outerMm, preservePublicRooms: false })),
  }
}

function privateRooms(doc: WorldDocumentV2, floorId: Id) {
  let index: FillClearance | undefined
  for (const room of doc.rooms) {
    if (room.floorId !== floorId || room.visibility !== 'gm') continue
    index ??= new FillClearance(4000)
    index.add(streetFootprint(room.polygonMm), 0, undefined, room.id)
  }
  return index
}

function propShape(p: PropV2) {
  const scale = p.scale ?? 1
  return propFootprint(p.positionMm, p.sizeMm.width * scale, p.sizeMm.depth * scale, p.rotationDeg)
}

function checkPublicStreet(
  doc: WorldDocumentV2, source: WorldDocumentV2, planned: WorldDocumentV2, road: PathV2, district: DistrictV2,
) {
  if (doc === source) return planned
  // Detached stamps never join an existing wall. Preserve original rows, including all private metadata.
  const rooms = planned.rooms.slice(source.rooms.length)
  const props = planned.props.slice(source.props.length)
  const hidden = privateRooms(doc, road.floorId)
  if (hidden) {
    const homes = new Set(district.members.filter(m => m.kind === 'room').map(m => m.entityId))
    const check = (shape: ReturnType<typeof streetFootprint>, gap: number, message: string) => {
      const conflictIds = hidden.conflictIds(shape, gap)
      if (conflictIds.length) throw Object.assign(new Error(message), { conflictIds })
    }
    for (const room of planned.rooms) if (homes.has(room.id)) {
      check(streetFootprint(room.polygonMm), 0, '公开住宅与私密房间冲突，请调整地区边界或添加玩家遮罩。')
    }
    for (let i = 1; i < road.centerlineMm.length; i++) {
      check(streetFootprint([road.centerlineMm[i - 1], road.centerlineMm[i]]), road.widthMm / 2, '公开道路与私密房间冲突，请调整道路。')
    }
    for (const prop of props) check(propShape(prop), 0, '公开街景与私密房间冲突，请调整街道或添加玩家遮罩。')
  }
  return {
    ...doc, rooms: [...doc.rooms, ...rooms], props: [...doc.props, ...props],
    buildings: [...doc.buildings, ...planned.buildings.slice(source.buildings.length)],
    walls: [...doc.walls, ...planned.walls.slice(source.walls.length)],
    terrainAreas: [...doc.terrainAreas, ...planned.terrainAreas.slice(source.terrainAreas.length)],
  }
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
    if (doc.privacyMasks.some(m => m.floorId === area.floorId && blocked(m.polygonMm))
      || doc.terrainAreas.some(w => w.floorId === area.floorId && w.kind === 'water' && blocked(w.polygonMm))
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
  // planStreet hashes the road ID into every facade. Keep the original first street's appearance
  // even when a GM entity already occupies its usual ID. This local key never enters the document.
  const key = area.visibility === 'public' ? 'path-1' : road.id
  const planningDoc = { ...doc, packId, paths: [{ ...road, id: key }, ...doc.paths.filter(p => p.id !== road.id)] }
  const lots = planStreet(planningDoc, key, {
    layout: 'detached', seed: district.seed, side: district.side, setbackMm: 900,
    district: { originMm, minStation, maxStation },
  })
  const used = new Set(district.members.map(member => member.slot))
  for (const lot of lots) {
    const slot = 'home' + lot.key.slice(key.length)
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

const COMPETITION_MM = 550
const CLEARANCE_MM = 120
const MAX_SCALE_PERCENT = 110
const radius = ([, w, d]: readonly [string, number, number, number]) => Math.ceil(Math.hypot(w, d) * MAX_SCALE_PERCENT / 200)
const MAX_RADIUS_MM = Math.max(...Object.values(plants).map(radius))
const GROUND_RADIUS_MM = Math.max(radius(plants.fern), radius(plants['grass-tuft']), radius(plants['flower-patch']))

export interface DistrictPlanStats {
  readonly mode: 'incremental' | 'full'
  readonly evaluatedCells: number
  readonly totalCells: number
  readonly reusedProps: number
  readonly fallbackReason?: string
}

type Box = ReturnType<typeof streetFootprint>['bounds']
type ObstacleBounds = ReturnType<FillClearance['footprintBounds']>
interface PlantBaseline {
  rules: string
  polygon: PointMm[]
  obstacles: ObstacleBounds
  generated: ReadonlyMap<string, PropV2>
}

// District identity survives immutable direct edits. WorldStore reparses district rows, but keeps
// its reservation set. In either case a baseline is usable only after checking every reusable binding.
const byDistrict = new WeakMap<DistrictV2, PlantBaseline>()
const byStore = new WeakMap<ReadonlySet<Id>, Map<Id, PlantBaseline>>()

function plantGrid(canopy: boolean, bounds: BoundsMm, origin: PointMm) {
  const pitch = canopy ? 5600 : 3200
  const left = Math.floor((bounds.x - origin.x) / pitch) - 1
  const top = Math.floor((bounds.y - origin.y) / pitch) - 1
  const right = Math.floor((bounds.x + bounds.width - origin.x) / pitch) + 1
  const bottom = Math.floor((bounds.y + bounds.height - origin.y) / pitch) + 1
  const rows = bottom - top + 1
  const cells = (right - left + 1) * rows
  if (!Number.isSafeInteger(cells) || cells > 24000) throw new Error('地区太大，请分成较小的地块。')
  return { canopy, pitch, left, top, right, bottom, rows, cells, origin }
}
type Grid = ReturnType<typeof plantGrid>

function changedBoxes(prior: PlantBaseline, polygon: PointMm[], obstacles: ObstacleBounds) {
  const boxes: Box[] = []
  if (!sameJsonValue(prior.polygon, polygon)) {
    const ring = (points: PointMm[]): Polygon => [points.map(p => [p.x, p.y])]
    // XOR removes the shared length of edges, e.g. both long sides of an eastward extension.
    for (const [outer] of polygonClipping.xor(ring(prior.polygon), ring(polygon))) {
      boxes.push(streetFootprint(outer.map(([x, y]) => ({ x, y }))).bounds)
    }
  }
  for (const [key, box] of prior.obstacles) if (!obstacles.has(key)) boxes.push(box)
  for (const [key, box] of obstacles) if (!prior.obstacles.has(key)) boxes.push(box)
  return boxes
}

function markCells(grid: Grid, box: Box, reach: number, cells: Set<number>) {
  const { origin, pitch, left, top, right, bottom, rows } = grid
  const x0 = Math.max(left, Math.floor((box.minX - reach - origin.x) / pitch))
  const x1 = Math.min(right, Math.floor((box.maxX + reach - origin.x) / pitch))
  const y0 = Math.max(top, Math.floor((box.minY - reach - origin.y) / pitch))
  const y1 = Math.min(bottom, Math.floor((box.maxY + reach - origin.y) / pitch))
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.add((x - left) * rows + y - top)
}

function localCells(grids: Grid[], boxes: Box[], total: number) {
  const dirty = new Set<string>()
  const windows: Set<number>[] = []
  let count = 0
  for (const grid of grids) {
    const targets = new Set<number>(), halo = new Set<number>()
    const reach = (grid.canopy ? MAX_RADIUS_MM : GROUND_RADIUS_MM) + CLEARANCE_MM
    // Every candidate competes, even one rejected by a higher rank, an obstacle or the boundary.
    // Thus only direct neighbours can affect a target. Include a whole jitter cell and the maximum
    // rotated diameter. Canopy is processed first, so only trees can displace other trees.
    const influence = reach + grid.pitch + 2 * MAX_RADIUS_MM + COMPETITION_MM
    for (const box of boxes) {
      markCells(grid, box, reach, targets)
      markCells(grid, box, influence, halo)
      if (count + halo.size > total * .6) return
    }
    for (const i of targets) dirty.add(cellSlot(grid, i))
    windows.push(halo)
    count += halo.size
  }
  return { dirty, windows }
}

function cellSlot(grid: Grid, i: number) {
  return (grid.canopy ? 'tree:' : 'plant:') + (grid.left + Math.floor(i / grid.rows)) + ':' + (grid.top + i % grid.rows)
}

function* allCells(count: number) {
  for (let i = 0; i < count; i++) yield i
}

function growPlants(
  doc: WorldDocumentV2, district: DistrictV2, area: TerrainAreaV2, bounds: BoundsMm, fits: ReturnType<typeof boundary>,
  previous: Map<string, PropV2>, allocate: (kind: string) => string, packId: string, solid: boolean,
  prior: DistrictV2 | undefined, reserved: ReadonlySet<Id>, forceFull: boolean, regrow?: DistrictEdit['regrow'],
): { doc: WorldDocumentV2; stats: DistrictPlanStats } {
  const { anchorMm: origin, seed, density, kind } = district
  if (!density) return { doc, stats: { mode: 'full', evaluatedCells: 0, totalCells: 0, reusedProps: 0, fallbackReason: 'zero-density' } }
  const grids = [plantGrid(true, bounds, origin), plantGrid(false, bounds, origin)]
  const totalCells = grids[0].cells + grids[1].cells
  const isPublic = area.visibility === 'public'
  const obstacles = collectFillBlockers(doc, area.floorId, 4000, undefined, undefined, 0,
    { publicOnly: isPublic, vegetationPaddingMm: COMPETITION_MM - CLEARANCE_MM })
  if (!obstacles) throw new Error('这片地区的障碍物过多，请分区编辑。')
  const blocked = new Set(district.members.filter(m => !m.originKey).map(member => member.slot).filter(s => s.startsWith('tree:') || s.startsWith('plant:')))
  const storey = doc.floors.find(f => f.id === area.floorId)!
  const elevationMm = storey.heightfield ? storey.elevationMm : area.elevationMm
  const rules = JSON.stringify([doc.id, area.id, area.floorId, area.spaceId, area.layerId, area.visibility, elevationMm, packId, doc.packId,
    origin.x, origin.y, seed, density, kind, solid, [...blocked].sort()])
  const footprints = obstacles.footprintBounds()
  const baseline = !forceFull && prior && (byDistrict.get(prior) ?? byStore.get(reserved)?.get(area.id))
  let local: ReturnType<typeof localCells>, fallbackReason: string | undefined
  const slots = regrow && 'slots' in regrow ? new Set(regrow.slots) : undefined
  const regions = regrow && 'regions' in regrow ? regrow.regions : undefined
  if (regrow && !forceFull) {
    const boxes = regions?.map(ring => streetFootprint(ring).bounds) ?? [...slots!].map(slot => {
      const [kind, x, y] = slot.split(':')
      const pitch = kind === 'tree' ? 5600 : 3200
      const minX = origin.x + Number(x) * pitch, minY = origin.y + Number(y) * pitch
      return { minX, minY, maxX: minX + pitch, maxY: minY + pitch }
    })
    local = localCells(grids, boxes, totalCells)
    if (!local) fallbackReason = 'dirty-coverage-over-60%'
  } else if (forceFull) fallbackReason = 'full-reference'
  else if (!prior) fallbackReason = 'new-district'
  else if (!baseline) fallbackReason = 'missing-baseline'
  else if (baseline.rules !== rules) fallbackReason = 'rules-changed'
  else if (previous.size !== baseline.generated.size || [...previous].some(([slot, p]) => !sameJsonValue(p, baseline.generated.get(slot)))) {
    fallbackReason = 'members-changed'
  } else {
    try {
      local = localCells(grids, changedBoxes(baseline, area.polygonMm, footprints), totalCells)
      if (!local) fallbackReason = 'dirty-coverage-over-60%'
    } catch {
      fallbackReason = 'uncertain-geometry'
    }
  }

  const candidateIndex = new FillClearance(4000)
  const generated = new Map<string, PropV2>()
  const accept = (slot: string, prop: PropV2) => {
    generated.set(slot, prop)
    district.members.push({ kind: 'prop', slot, entityId: prop.id })
    if (generated.size > 10000) throw new Error('自动填充超过 10,000 件，请降低密度或缩小地区。')
  }
  if (local) for (const [slot, prop] of previous) {
    const { x, y } = prop.positionMm
    // On retreat the old grid can extend beyond the new grid, where no cell will be visited.
    if (x < bounds.x || x > bounds.x + bounds.width || y < bounds.y || y > bounds.y + bounds.height) continue
    if (!local.dirty.has(slot)) accept(slot, prop)
  }
  const reusedProps = generated.size
  let evaluatedCells = 0
  for (const [layer, grid] of grids.entries()) {
    const { pitch, canopy } = grid
    const candidates = []
    for (const i of local?.windows[layer] ?? allCells(grid.cells)) {
      evaluatedCells++
      const x = grid.left + Math.floor(i / grid.rows), y = grid.top + i % grid.rows
      const slot = cellSlot(grid, i)
      const rng = createSeededRng(stableHash(slot) ^ seed)
      const limit = canopy ? (kind === 'forest' ? 1 : kind === 'village' ? 0.72 : 0.15) : 1
      if (!rng.chance(limit * density / 100)) continue
      const category = canopy ? rng.pick(['pine-tree', 'broadleaf-tree'] as const)
        : rng.pick(['grass-tuft', 'grass-tuft', 'flower-patch', 'fern'] as const)
      const [name, width, depth, height] = plants[category]
      const positionMm = { x: origin.x + x * pitch + rng.int(0, pitch - 1), y: origin.y + y * pitch + rng.int(0, pitch - 1) }
      const scale = rng.int(70, MAX_SCALE_PERCENT) / 100, rotationDeg = rng.int(0, 359)
      const shape = propFootprint(positionMm, width * scale, depth * scale, rotationDeg)
      const data: Omit<PropV2, 'id'> = {
        name, category, sizeMm: { width, depth, height }, positionMm, scale, rotationDeg, modelSeed: rng.pick(FILL_MODEL_SEEDS),
        floorId: area.floorId, layerId: area.layerId, visibility: area.visibility, elevationMm,
        ...(area.spaceId && { spaceId: area.spaceId }),
        ...(packId === doc.packId ? {} : { packId }),
        ...(canopy ? { layer: 'canopy', volumeKind: 'tree' } : { layer: 'ground', isDecoration: true }),
        ...(isPublic && (!canopy || !solid) ? { publicBackdrop: true, isDecoration: true, nameOrigin: 'generated' } : {}),
      }
      candidates.push({ slot, shape, data, rank: rng.next() })
    }
    candidates.sort((a, b) => a.rank - b.rank || (a.slot < b.slot ? -1 : 1))
    for (const { slot, shape, data } of candidates) {
      const target = (!local || local.dirty.has(slot)) && (!slots || slots.has(slot))
        && (!regions || regions.some(ring => pointInPolygonMm(data.positionMm, ring)))
      const overlaps = target && candidateIndex.blocks(shape, COMPETITION_MM)
      candidateIndex.add(shape)
      if (!target || overlaps || blocked.has(slot) || !fits(shape) || obstacles.blocks(shape, CLEARANCE_MM)) continue
      const old = previous.get(slot)
      const prop = { id: old?.id ?? allocate('prop'), ...data }
      accept(slot, old && sameJsonValue(old, prop) ? old : prop)
    }
  }

  // A private room can invalidate a solid plan, including a reused tree, but cannot influence any draw.
  const hidden = isPublic && solid && privateRooms(doc, area.floorId)
  if (hidden) {
    const pinned = new Set(district.members.filter(m => (m.pinned || m.seamHeld) && m.slot.startsWith('tree:')).map(m => m.entityId))
    const conflicts = (p: PropV2) => p.layer === 'canopy' && p.visibility === 'public' && !p.isDecoration && hidden.blocks(propShape(p), 0)
    if ([...generated.values()].some(conflicts) || doc.props.some(p => pinned.has(p.id) && conflicts(p))) {
      throw new Error('公开实体林与私密房间冲突，请改用景观林、调整范围或添加玩家遮罩。')
    }
  }
  const snapshot = { rules, polygon: area.polygonMm.map(p => ({ ...p })), obstacles: footprints, generated }
  if (!regrow) byDistrict.set(district, snapshot)
  if (!forceFull && !regrow) {
    const cache = byStore.get(reserved) ?? new Map<Id, PlantBaseline>()
    if (cache.size > 1) {
      const live = new Set(doc.districts?.map(d => d.areaId))
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
    }
    cache.set(area.id, snapshot)
    byStore.set(reserved, cache)
  }
  return {
    doc: { ...doc, props: [...doc.props, ...generated.values()] },
    stats: { mode: local ? 'incremental' : 'full', evaluatedCells, totalCells, reusedProps, ...(fallbackReason && { fallbackReason }) },
  }
}

/** A preview is an immutable proposal. Only WorldStore commits it and records the undo step. */
export function planDistrict(
  before: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id> = new Set(),
  linkedRooms: ReadonlySet<Id> = new Set(),
): WorldDocumentV2 {
  return planDistrictWithStats(before, edit, reserved, linkedRooms).doc
}

export function planDistrictWithStats(
  before: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id> = new Set(),
  linkedRooms: ReadonlySet<Id> = new Set(),
) {
  return plan(before, edit, reserved, linkedRooms, false)
}

/** Reference path enumerates both grids from scratch, including all rejected candidates. */
export function planPlantsFullReference(
  before: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id> = new Set(),
  linkedRooms: ReadonlySet<Id> = new Set(),
): WorldDocumentV2 {
  return plan(before, edit, reserved, linkedRooms, true).doc
}

function plan(
  before: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id>, linkedRooms: ReadonlySet<Id>, forceFull: boolean,
) {
  const index = before.terrainAreas.findIndex(a => a.id === edit.areaId && a.kind === 'ground')
  const prior = before.districts?.find(d => d.areaId === edit.areaId)
  const source = prior ? districtGround(before, prior) : before.terrainAreas[index]
  if (!source || isLayerLocked(before, source.layerId)) throw new Error('请选择未锁定的地面。')
  const area = { ...source, polygonMm: edit.polygonMm ?? source.polygonMm }
  if (area.polygonMm.length > 2048 || !isSimplePolygonMm(area.polygonMm)) throw new Error('请使用无自交的简单地块。')
  if (!Number.isSafeInteger(edit.seed) || !Number.isInteger(edit.density) || edit.density < 0 || edit.density > 100) {
    throw new Error('请检查种子和密度。')
  }
  if (edit.waterForm !== undefined && !['auto', 'river', 'lake'].includes(edit.waterForm)) {
    throw new Error('请选择自动、河流或湖泊。')
  }
  if (edit.plateauHeightMm !== undefined && (!Number.isInteger(edit.plateauHeightMm)
    || edit.plateauHeightMm < 600 || edit.plateauHeightMm > 12000)) {
    throw new Error('高台高度必须是 600 到 12000 毫米之间的整数。')
  }
  const fits = boundary(area.polygonMm)
  const bounds = districtBounds(area.polygonMm)
  const allocate = createWorldIdAllocator(before, reserved)
  const floorId = area.floorId
  const floors = before.floors.map(floor => floor.id === floorId
    ? { ...floor, boundsMm: expandedBoundsMm(floor.boundsMm, area.polygonMm) } : floor)
  const outline = prior?.domain?.kind === 'outline' ? prior.domain : undefined
  let doc = { ...before, floors, terrainAreas: outline ? before.terrainAreas : before.terrainAreas.with(index, area) }
  const district: DistrictV2 = {
    id: prior?.id ?? area.id, originKey: prior?.originKey ?? area.id,
    domain: outline ? { ...outline, polygonMm: area.polygonMm } : { kind: 'ground', areaId: area.id },
    floorId, areaId: area.id, anchorMm: prior?.anchorMm ?? { x: bounds.x, y: bounds.y },
    seed: edit.seed, density: edit.density, kind: edit.kind, side: edit.side, members: [],
    ...(edit.kind === 'water' && { waterForm: edit.waterForm ?? prior?.waterForm ?? 'auto' }),
    ...(edit.kind === 'plateau' && { plateauHeightMm: edit.plateauHeightMm ?? prior?.plateauHeightMm ?? 2200 }),
    ...(prior?.generationPacks ? { generationPacks: prior.generationPacks } : {}),
  }
  const buildingsPackId = resolveDistrictGenerationPack(district, 'buildings', doc.packId)
  const propsPackId = resolveDistrictGenerationPack(district, 'props', doc.packId)
  const surfacesPackId = resolveDistrictGenerationPack(district, 'surfaces', doc.packId)
  if (edit.regrow && prior) {
    if (isEcologicalDistrict(prior.kind)) {
      return { doc: before, stats: { mode: 'full' as const, evaluatedCells: 0, totalCells: 0, reusedProps: 0 } }
    }
    const repair = { ...prior, members: prior.members.slice() }
    const solid = prior.kind === 'forest' && districtForestRole(prior, new Map(before.props.map(p => [p.id, p]))) === 'solid'
    const growth = growPlants(before, repair, area, bounds, fits, new Map(), allocate,
      propsPackId, solid, prior, reserved, forceFull, edit.regrow)
    repair.members.sort((a, b) => a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0)
    return { doc: { ...growth.doc, districts: before.districts!.map(d => d === prior ? repair : d) }, stats: growth.stats }
  }
  let road: PathV2 | undefined
  if (edit.kind === 'village') {
    if (edit.pattern) {
      const { pattern, assets } = installStreetPattern(doc, edit, allocate)
      district.pattern = pattern
      doc = { ...doc, assets }
    }
    const roadId = edit.roadId ?? (prior?.kind === 'village' ? prior.roadId : undefined)
    const path = before.paths.find(p => p.id === roadId)
    if (edit.roadId && (!path || path.kind !== 'road' || path.floorId !== floorId || isLayerLocked(doc, path.layerId)
      || (area.visibility === 'public' && path.visibility === 'gm'))) throw new Error('请选择同层可用的道路。')
    road = path ? edit.extendRoad ? extendStreet(path, districtBounds(source.polygonMm), bounds, area, streetSource(doc, area)) : path
      : makeRoad(area, allocate('path'), bounds, surfacesPackId === doc.packId ? undefined : surfacesPackId)
    if (!path && district.pattern) {
      road.widthMm = district.pattern.roadWidthMm
      road.material = district.pattern.roadMaterial
    }
    if (!path) {
      const used = new Set(prior?.members.map(m => m.slot))
      let index = 0
      while (used.has('eco:village:road:' + index)) index++
      district.members.push({ kind: 'path', slot: 'eco:village:road:' + index, entityId: road.id })
    }
    district.roadId = road.id
    district.roadAnchorMm = prior?.roadId === road.id ? prior.roadAnchorMm ?? road.centerlineMm[0] : road.centerlineMm[0]
    if (district.pattern && path && edit.sourceStreet?.roadId === path.id) {
      district.roadAnchorMm = edit.sourceStreet.anchorMm
      district.members.push(...adoptStreet(doc, district, district.pattern, edit.sourceStreet))
    }
    doc = { ...doc, paths: path ? doc.paths.with(doc.paths.indexOf(path), road) : [...doc.paths, road] }
  }

  // "Only on this map" also protects objects previously managed by the old district.
  const keep = new Set(district.pattern && edit.sourceStreet?.roadId === road?.id ? edit.sourceStreet?.keepIds : undefined)
  const previousDistrict = prior && keep.size ? { ...prior, members: prior.members.map(m =>
    m.entityId && keep.has(m.entityId) ? { ...m, pinned: true } : m) } : prior
  if (previousDistrict) doc = retainStreet(doc, previousDistrict, district, edit, fits, linkedRooms)
  const props = new Map(doc.props.map(p => [p.id, p]))
  const previousRole = prior?.kind === 'forest' ? districtForestRole(prior, props) : 'backdrop'
  if (edit.kind === 'forest') district.forestRole = edit.forestRole ?? previousRole
  const solid = district.forestRole === 'solid'
  const rooms = new Map(doc.rooms.map(r => [r.id, r]))
  const previous = new Map<string, PropV2>()
  const previousEco = new Map<string, DistrictMemberV2>()
  const detached = new Set<string>()
  const retained: DistrictMemberV2[] = [...district.members]
  const adopted = new Set(retained.map(m => m.entityId))
  const sameFront = unchangedFrontage(edit.previousRoad, road, district.roadAnchorMm)
  // Test held footprints against projected obstacles without their own generated peers.
  const held = previousDistrict?.members.some(m => m.seamHeld) && prior?.kind === edit.kind &&
    prior.density === edit.density && prior.seed === edit.seed &&
    (!edit.forestRole || edit.forestRole === previousRole)
  let seamBlockers: FillClearance | undefined
  if (held && prior) {
    const auto = new Set(prior.members.filter(m => !m.pinned && (!m.originKey || m.seamHeld)).map(m => m.entityId))
    seamBlockers = collectFillBlockers({ ...doc, props: doc.props.filter(p => !auto.has(p.id)) },
      floorId, 4000, undefined, undefined, 0, { publicOnly: area.visibility === 'public',
        vegetationPaddingMm: COMPETITION_MM - CLEARANCE_MM })
    if (!seamBlockers) throw new Error('地区的障碍物过多，请分区编辑。')
  }
  for (const member of previousDistrict?.members ?? []) {
    const id = member.entityId
    if (member.slot.startsWith('street:') || (id && adopted.has(id))) continue
    if (!id || member.pinned || (member.originKey && !member.seamHeld) || linkedRooms.has(id)) {
      retained.push(id && linkedRooms.has(id) ? pinMember(member) : member)
      continue
    }
    if (member.kind === 'terrain' || member.kind === 'escarpment' || member.kind === 'path') {
      const entity = member.kind === 'terrain' ? doc.terrainAreas.find(a => a.id === id)
        : member.kind === 'escarpment' ? doc.escarpments?.find(a => a.id === id) : doc.paths.find(a => a.id === id)
      if (!entity) continue
      if (id === road?.id) {
        retained.push(member)
        continue
      }
      const shared = before.districts?.some(d => d !== prior && (d.roadId === id || d.areaId === id || d.members.some(m => m.entityId === id)))
        || before.paths.some(p => p.pinnedSource?.id === id)
        || (member.kind === 'path' && ('mapLabel' in entity && entity.mapLabel || 'pinnedRelationKeys' in entity && entity.pinnedRelationKeys?.length))
        || (member.kind === 'terrain' && 'bakedWaterGroup' in entity && entity.bakedWaterGroup)
      if (shared || isLayerLocked(doc, entity.layerId)) retained.push(pinMember(member))
      else {
        if (prior?.kind === district.kind) previousEco.set(member.slot, member)
        if (member.kind === 'terrain') doc = { ...doc, terrainAreas: doc.terrainAreas.filter(a => a.id !== id) }
        else if (member.kind === 'escarpment') doc = { ...doc, escarpments: doc.escarpments?.filter(a => a.id !== id) }
        else doc = { ...doc, paths: doc.paths.filter(a => a.id !== id) }
      }
    } else if (member.kind === 'prop') {
      const prop = props.get(id)
      if (prop && member.seamEdgeMm && seamBlockers && seamIntact(doc, area, member.seamEdgeMm) &&
        !seamBlockers.blocks(propShape(prop), CLEARANCE_MM)) {
        retained.push(member)
      } else if (prop && !isLayerLocked(doc, prop.layerId)) {
        if (!member.originKey) {
          previous.set(member.slot, prop)
          if (prior?.kind === district.kind && member.slot.startsWith('eco:')) previousEco.set(member.slot, member)
        }
        detached.add(id)
      } else retained.push(member)
    } else {
      const room = rooms.get(id)
      if (!room) continue
      const keep = room.purpose !== 'district-exterior' || isLayerLocked(doc, room.layerId)
        || doc.walls.some(w => w.roomIds.includes(id) && (w.roomIds.length > 1 || isLayerLocked(doc, w.layerId)))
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
    const street = streetSource(doc, area)
    if (!street.paths.some(p => p.id === road.id)) throw new Error('请选择同层可用的公开道路。')
    const planned = district.pattern
      ? growPattern(street, district, road, area, fits, stationOrigin(road, district.roadAnchorMm), occupied, allocate,
        buildingsPackId, propsPackId, surfacesPackId)
      : growStreet(street, district, road, area, fits, occupied, buildingsPackId)
    doc = checkPublicStreet(doc, street, planned, road, district)
  }
  const plants = isEcologicalDistrict(district.kind)
    ? { doc: growEcologicalDistrict(doc, district, area, bounds, fits, allocate, previousEco, propsPackId, surfacesPackId),
      stats: { mode: 'full' as const, evaluatedCells: 0, totalCells: 0, reusedProps: 0 } }
    : growPlants(doc, district, area, bounds, fits, previous, allocate, propsPackId, solid, prior, reserved, forceFull)
  doc = plants.doc
  // Keep the draw order of pre-existing props, including hand-placed additions and edited trees.
  const priorOrder = new Map(before.props.map((p, i) => [p.id, i]))
  doc.props = doc.props.toSorted((a, b) => (priorOrder.get(a.id) ?? priorOrder.size) - (priorOrder.get(b.id) ?? priorOrder.size))
  district.members.sort((a, b) => a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0)
  const districts = prior ? before.districts!.map(d => d === prior ? district : d) : [...before.districts ?? [], district]
  return { doc: { ...doc, districts }, stats: plants.stats }
}
