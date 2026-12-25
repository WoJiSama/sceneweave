import polygonClipping, { type Polygon } from 'polygon-clipping'
import { hasNonFlatHeightfield, isMapGround, ringsOverlap, wallsConflict } from './assembly-geometry.js'
import { filterWorldForAudience } from './audience.js'
import { mapBuildingOverridePositions } from './building-attributes.js'
import { edgeOnRing } from './district.js'
import { mergeAdjacentPolygonsMm, MIN_DISTRICT_PIECE_AREA_MM2, polygonAreaTwiceBigInt, transferPolygonRegionMm } from './district-geometry.js'
import { cleanPointsMm, isSimpleRingMm } from './drawing.js'
import { extractPublicBoundaryPorts, type BoundaryPort, type ElasticInsertRequest } from './elastic-insert.js'
import { getTokenFootprintMm } from './map-token.js'
import { cloneJsonDocument } from './safe-json.js'
import { escarpmentCorridor } from './spatial/escarpment.js'
import { footprintInside } from './spatial/ownership.js'
import { onRingBoundary, pointInPolygonMm } from './spatial/privacy.js'
import { distancePointToSegmentMm } from './topology.js'
import { getTacticalGrid } from './tactical-grid.js'
import { parseWorldEdit } from './validate.js'
import { measurePathDeckMm } from './world.js'
import type { PointMm, PropV2, WorldDocumentV2 } from './world.js'

export interface StructureGraftRequest {
  sourceAreaId: string
  targetAreaId: string
  lassoMm: PointMm[]
  offsetMm: PointMm
  externalLinks?: ElasticInsertRequest['externalLinks']
}

type Failure = { ok: false; reason: string; conflictIds?: string[] }
type Result = Failure | { ok: true; doc: WorldDocumentV2; movedIds: string[]; transferredMm: PointMm[][]; ports: BoundaryPort[] }
type GraftGeometry = { ok: true; sourceMm: PointMm[]; targetMm: PointMm[]; transferredMm: PointMm[][] }

function reject(reason: string, ...ids: string[]): Failure {
  return { ok: false, reason, ...(ids.length && { conflictIds: [...new Set(ids)] }) }
}

function safePoint(point: PointMm) {
  return Number.isSafeInteger(point?.x) && Number.isSafeInteger(point?.y)
}

function translate(offset: PointMm) {
  return (point: PointMm): PointMm => {
    const moved = { x: point.x + offset.x, y: point.y + offset.y }
    if (!safePoint(moved)) throw new RangeError('平移后的坐标须为安全整数毫米。')
    return moved
  }
}

function geometry(source: PointMm[], target: PointMm[], request: StructureGraftRequest): GraftGeometry | Failure {
  if (!request.offsetMm.x && !request.offsetMm.y) return transferPolygonRegionMm(source, target, request.lassoMm)
  const lasso = cleanPointsMm(request.lassoMm, true)
  if (!isSimpleRingMm(lasso, 0)) return reject('套索须为简单无孔多边形。')
  if (ringsOverlap(source, target)) return reject('源区和目标区内部重叠。')
  // 先在源区的局部坐标中切出地块，再到目标坐标合并，避免平移前后轮廓串到同一布尔运算。
  const origin = source[0]
  const local = translate({ x: -origin.x, y: -origin.y })
  const world = translate(origin)
  const polygon = (ring: PointMm[]): Polygon => [ring.map(point => {
    const { x, y } = local(point)
    return [x, y]
  })]
  const a = polygon(source), b = polygon(lasso)
  const pieces = polygonClipping.intersection(a, b)
  const remaining = polygonClipping.difference(a, b)
  if (!pieces.length || remaining.length !== 1 || remaining[0].length !== 1)
    return reject('请从源区边缘切出地块，源区须保留一片无孔区域。')
  const read = (poly: Polygon) => {
    if (poly.length !== 1) return
    const points = poly[0].map(([x, y]) => ({ x, y }))
    if (!points.every(safePoint)) return
    const ring = cleanPointsMm(points.map(world), true)
    if (isSimpleRingMm(ring, 0) && polygonAreaTwiceBigInt(ring) >= 2n * MIN_DISTRICT_PIECE_AREA_MM2) return ring
  }
  const sourceMm = read(remaining[0])
  const parts = pieces.map(read)
  if (!sourceMm || parts.some(part => !part)) return reject('切分结果须为完整、无孔且足够大的整数毫米地块。')
  const originalParts = parts as PointMm[][]
  if (originalParts.reduce((sum, ring) => sum + polygonAreaTwiceBigInt(ring), polygonAreaTwiceBigInt(sourceMm))
    !== polygonAreaTwiceBigInt(source)) return reject('无法以整数毫米保留源区面积。')
  const transferredMm = originalParts.map(part => part.map(translate(request.offsetMm)))
  for (const part of transferredMm) {
    if (ringsOverlap(part, sourceMm)) return reject('嫁接后的地块与保留的源区相交。')
  }
  let targetMm = target
  const pending = transferredMm.slice()
  while (pending.length) {
    const index = pending.findIndex(piece => mergeAdjacentPolygonsMm(targetMm, piece).ok)
    if (index === -1) return reject('移动后的地块须与目标区沿边相接，且合并后保持无孔。')
    const merged = mergeAdjacentPolygonsMm(targetMm, pending[index])
    if (!merged.ok) return merged
    targetMm = merged.polygonMm
    pending.splice(index, 1)
  }
  return { ok: true, sourceMm, targetMm, transferredMm }
}

/** Shared polylines follow the first boundary through corners and split only at gaps. */
export function sharedGraftSeams(left: PointMm[], right: PointMm[]): PointMm[][] {
  const nodes = left.flatMap((a, i) => {
    const b = left[(i + 1) % left.length]
    const axis = a.x === b.x ? 'y' : 'x'
    const direction = Math.sign(b[axis] - a[axis])
    const interior = right.filter(point => point[axis] > Math.min(a[axis], b[axis])
      && point[axis] < Math.max(a[axis], b[axis]) && onRingBoundary(point, [a, b]))
    return [a, ...interior.sort((p, q) => direction * (p[axis] - q[axis]))]
  })
  const segments = nodes.map((point, i): [PointMm, PointMm] => [point, nodes[(i + 1) % nodes.length]])
  const shared = segments.map(edge => edgeOnRing(edge, right))
  const firstGap = shared.indexOf(false)
  const chains: PointMm[][] = []
  let chain: PointMm[] = []
  for (let i = 1; i <= segments.length; i++) {
    const index = (firstGap + i) % segments.length
    const [a, b] = segments[index]
    if (shared[index]) {
      if (!chain.length) {
        chain = [a]
        chains.push(chain)
      }
      chain.push(b)
    } else chain = []
  }
  return chains
}

function crossesInterior([a, b]: PointMm[], ring: PointMm[]) {
  const turn = (u: PointMm, v: PointMm, w: PointMm) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x)
  return [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }].some(point =>
    !onRingBoundary(point, ring) && pointInPolygonMm(point, ring)) || ring.some((c, i) => {
    const d = ring[(i + 1) % ring.length]
    return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0
  })
}

function propRing(doc: WorldDocumentV2, prop: PropV2) {
  const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, getTacticalGrid(doc)) : prop.sizeMm
  const scale = prop.scale ?? 1
  return rotatedBox(prop.positionMm, width * scale, depth * scale, prop.rotationDeg)
}

function rotatedBox(center: PointMm, width: number, depth: number, rotationDeg: number) {
  const angle = rotationDeg * Math.PI / 180
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({
    x: center.x + 0.5 * (i * width * Math.cos(angle) - j * depth * Math.sin(angle)),
    y: center.y + 0.5 * (i * width * Math.sin(angle) + j * depth * Math.cos(angle)),
  }))
}

function pathRing(path: WorldDocumentV2['paths'][number]) {
  const corners = measurePathDeckMm(path)?.corners ?? []
  return [...corners.map(p => p.left), ...corners.map(p => p.right).reverse()]
}

type Node = { id: string; floorId: string; points?: PointMm[]; layerId?: string; spaceId?: string; kind?: string }
type Motion = { ids: Set<string>; nodes: Node[] }

function motion(doc: WorldDocumentV2, floorId: string, rings: PointMm[][], request: StructureGraftRequest): Motion | Failure {
  const translating = !!(request.offsetMm.x || request.offsetMm.y)
  const areaIds = [request.sourceAreaId, request.targetAreaId]
  const districtAreas = new Set(doc.districts?.map(d => d.areaId))
  const layers = new Map(doc.layers?.map(layer => [layer.id, layer]))
  const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
  const yards = doc.terrainAreas.filter(item => !areaIds.includes(item.id) && !isMapGround(item, floors.get(item.floorId)!))
  const nodes: Node[] = [
    ...doc.rooms.map(item => ({ ...item, kind: 'room', points: item.polygonMm })),
    ...doc.walls.map(item => ({ ...item, kind: 'wall', points: [item.startMm, item.endMm] })),
    ...doc.buildings,
    ...doc.props.map(item => ({ ...item, kind: 'prop', points: propRing(doc, item) })),
    ...doc.paths.map(item => ({ ...item, kind: 'path', points: pathRing(item) })),
    ...[...doc.notes, ...doc.lights].map(item => ({ ...item, points: [item.positionMm] })),
    ...doc.privacyMasks.map(item => ({ ...item, kind: 'mask', points: item.polygonMm })),
    ...yards.map(item => ({ ...item, kind: 'terrain', points: item.polygonMm })),
    ...(doc.assemblies ?? []).map(item => ({ ...item, points: [item.anchorMm], layerId: item.editLayerId })),
  ]
  const all = new Map(nodes.map(node => [node.id, node]))
  const edges = new Map<string, Set<string>>()
  const connect = (a: string, b?: string) => {
    if (!b) return
    for (const [id, peer] of [[a, b], [b, a]]) {
      if (!edges.has(id)) edges.set(id, new Set())
      edges.get(id)!.add(peer)
    }
  }
  for (const node of nodes) connect(node.id, node.layerId ? layers.get(node.layerId)?.assemblyId : undefined)
  for (const group of doc.assemblies ?? []) connect(group.id, group.parentId)
  for (const building of doc.buildings) for (const id of building.roomIds) connect(building.id, id)
  for (const room of doc.rooms) {
    connect(room.id, room.buildingId)
    connect(room.id, room.storeySection?.sourceRoomId)
    connect(room.id, room.bakedWaterGroup)
  }
  for (const wall of doc.walls) {
    connect(wall.id, wall.buildingId)
    for (const id of wall.roomIds) connect(wall.id, id)
    for (const opening of wall.openings) {
      connect(wall.id, opening.pinnedSource?.id)
      connect(wall.id, opening.pinnedSource?.bakedWaterGroup)
    }
  }
  for (const item of [...doc.lights, ...doc.props]) connect(item.id, item.roomId)
  for (const item of doc.props) connect(item.id, item.bakedJoinGroup)
  if (translating && doc.relations?.enabled) {
    for (const floor of doc.floors) {
      const view = filterWorldForAudience(doc, 'gm', floor.id)
      for (const record of view.derivedRelations?.records ?? []) {
        if (record.kind === 'wall-mount' || record.kind === 'bridge-mount') {
          for (const id of record.sourceIds) connect(record.intentOwner.id, id)
        }
      }
    }
  }
  for (const path of doc.paths) {
    connect(path.id, path.pinnedSource?.id)
    connect(path.id, path.stairConnection?.fromRoomId)
    connect(path.id, path.stairConnection?.toRoomId)
  }
  for (const area of yards) connect(area.id, area.bakedWaterGroup)
  for (const mask of doc.privacyMasks) {
    for (const node of nodes) {
      if (node.id === mask.id || node.floorId !== mask.floorId || !node.points?.length || node.kind === 'terrain') continue
      if ((node.points.length > 2 && ringsOverlap(mask.polygonMm, node.points))
        || (node.points.length === 2 && crossesInterior(node.points, mask.polygonMm))
        || footprintInside(node.points, mask.polygonMm, false)) connect(mask.id, node.id)
    }
  }

  const located = new Map<string, boolean>()
  const seeds: string[] = []
  for (const node of nodes) {
    if (node.floorId !== floorId || !node.points?.length) continue
    const contained = rings.some(ring => footprintInside(node.points!, ring, node.points!.length > 2))
    const split = !contained && rings.some(ring => node.points!.length === 2 ? crossesInterior(node.points!, ring)
      : node.points!.length > 2 && ringsOverlap(node.points!, ring))
    if (split && (node.kind === 'room' || node.kind === 'mask' || (translating && !districtAreas.has(node.id)))) {
      return reject('套索边缘切过结构、物件或遮罩，请调整范围。', node.id)
    }
    located.set(node.id, contained)
    if (contained) seeds.push(node.id)
  }

  if (translating) {
    const waters = yards.filter(area => area.kind === 'water' && area.floorId === floorId)
    for (const water of waters) {
      if (rings.some(ring => sharedGraftSeams(ring, water.polygonMm).length)
        || (located.get(water.id) && waters.some(other => !located.get(other.id)
          && (ringsOverlap(water.polygonMm, other.polygonMm) || sharedGraftSeams(water.polygonMm, other.polygonMm).length)))) {
        return reject('嫁接边缘会拆开连续水域或岸线。', water.id)
      }
    }
  }

  const ids = new Set<string>()
  const checked = new Set<string>()
  for (let i = 0; i < seeds.length; i++) {
    const id = seeds[i]
    if (checked.has(id)) continue
    checked.add(id)
    const node = all.get(id)
    if (node) {
      const layer = node.layerId && layers.get(node.layerId)
      if (layer && layer.locked) return reject('选中的结构包含锁定图层。', id, layer.id)
      if (located.get(id) === false) return reject('选区会拆开共墙、楼层、遮罩或已附着的结构。', id, ...edges.get(id) ?? [])
      if (districtAreas.has(id) || node.spaceId) return reject('嫁接暂不支持搬动其他活分区或独立建造空间。', id)
      ids.add(id)
    }
    for (const peer of edges.get(id) ?? []) seeds.push(peer)
  }
  return { ids, nodes }
}

function applyMotion(doc: WorldDocumentV2, ids: Set<string>, move: (point: PointMm) => PointMm) {
  const roof = (spec: WorldDocumentV2['buildings'][number]['roof']) => {
    if (spec.chimneyPositionMm) spec.chimneyPositionMm = move(spec.chimneyPositionMm)
  }
  for (const building of doc.buildings) {
    if (!ids.has(building.id)) continue
    roof(building.roof)
    if (building.profile) building.profile = mapBuildingOverridePositions(building.profile, move)
  }
  for (const room of doc.rooms) {
    if (!ids.has(room.id)) continue
    room.polygonMm = room.polygonMm.map(move)
    if (room.tower) room.tower.centerMm = move(room.tower.centerMm)
    if (room.frontage) roof(room.frontage.roof)
  }
  for (const wall of doc.walls) {
    if (!ids.has(wall.id)) continue
    wall.startMm = move(wall.startMm)
    wall.endMm = move(wall.endMm)
  }
  for (const item of [...doc.props, ...doc.lights, ...doc.notes]) {
    if (ids.has(item.id)) item.positionMm = move(item.positionMm)
  }
  for (const item of [...doc.terrainAreas, ...doc.privacyMasks]) {
    if (!ids.has(item.id)) continue
    item.polygonMm = item.polygonMm.map(move)
    if ('fluid' in item && item.fluid) {
      const { fluid } = item
      if (fluid.centerlineMm) fluid.centerlineMm = fluid.centerlineMm.map(move)
      if (fluid.bankOverrides) {
        for (const bank of fluid.bankOverrides) {
          bank.start.pointMm = move(bank.start.pointMm)
          bank.end.pointMm = move(bank.end.pointMm)
        }
      }
    }
  }
  for (const path of doc.paths) if (ids.has(path.id)) path.centerlineMm = path.centerlineMm.map(move)
  for (const group of doc.assemblies ?? []) if (ids.has(group.id)) group.anchorMm = move(group.anchorMm)
}

function collision(doc: WorldDocumentV2, motion: Motion, move: (point: PointMm) => PointMm, floorId: string, landing: PointMm[][]) {
  const conflict = (a: string, b: string) => reject('嫁接落点与静止占地或墙体冲突。', a, b)
  const { ids, nodes } = motion
  const testKinds = new Set(['room', 'mask', 'prop', 'path'])
  const occupied = nodes.filter(node => node.kind && testKinds.has(node.kind) && (node.points?.length ?? 0) > 2)
  for (const node of occupied) {
    if (!ids.has(node.id)) continue
    const ring = node.points!.map(move)
    for (const stationary of occupied) {
      if (stationary.floorId !== node.floorId || ids.has(stationary.id)) continue
      if (node.kind === 'path' && stationary.kind === 'path') continue
      if (ringsOverlap(ring, stationary.points!)) return conflict(node.id, stationary.id)
    }
  }
  const stationaryWalls = doc.walls.filter(wall => !ids.has(wall.id))
  for (const wall of doc.walls) {
    if (!ids.has(wall.id)) continue
    const shifted = { ...wall, startMm: move(wall.startMm), endMm: move(wall.endMm) }
    const host = stationaryWalls.find(other => other.floorId === shifted.floorId
      && (wallsConflict(shifted, other) || wallsConflict(other, shifted)))
    if (host) return conflict(wall.id, host.id)
  }
  const locked = new Set(doc.layers?.filter(layer => layer.locked).map(layer => layer.id))
  for (const node of nodes) {
    if (ids.has(node.id) || node.floorId !== floorId || !node.layerId || !locked.has(node.layerId) || !node.points?.length) continue
    if (landing.some(ring => footprintInside(node.points!, ring, node.points!.length > 2)
      || (node.points!.length > 2 && ringsOverlap(node.points!, ring)))) return conflict(node.id, node.layerId)
  }
}

function unsupportedSpatial(doc: WorldDocumentV2, selected: Motion, floorId: string, original: PointMm[][],
  landing: PointMm[][], move: (p: PointMm) => PointMm) {
  const zones = new Map<string, PointMm[][]>([[floorId, [...original, ...landing]]])
  for (const node of selected.nodes) {
    if (!selected.ids.has(node.id) || (node.points?.length ?? 0) < 3) continue
    const floorZones = zones.get(node.floorId) ?? []
    floorZones.push(node.points!, node.points!.map(move))
    zones.set(node.floorId, floorZones)
  }
  const overlaps = (id: string, ring: PointMm[]) => zones.get(id)?.some(zone => ringsOverlap(zone, ring))
  const blocked = (id: string) => reject('嫁接范围与水域、复杂地表或独立建造空间冲突。', id)
  for (const floor of doc.floors) {
    if (zones.has(floor.id) && (floor.terrainDomain === 'patches' || hasNonFlatHeightfield(floor))) return blocked(floor.id)
  }
  for (const area of doc.terrainAreas) {
    if (area.groundSupport && area.groundSupport.mode !== 'grounded' && overlaps(area.floorId, area.polygonMm)) return blocked(area.id)
    if (area.kind === 'water' && !selected.ids.has(area.id) && area.floorId === floorId
      && landing.some(ring => ringsOverlap(ring, area.polygonMm))) return blocked(area.id)
  }
  for (const cut of doc.excavations ?? []) {
    if (overlaps(cut.floorId, cut.polygonMm) || overlaps(cut.terrainFloorId, cut.polygonMm)) return blocked(cut.id)
  }
  for (const cliff of doc.escarpments ?? []) {
    if (!zones.has(cliff.floorId)) continue
    const body = escarpmentCorridor(cliff)
    if (body?.some(ring => overlaps(cliff.floorId, ring)) || zones.get(cliff.floorId)!.some(zone =>
      cliff.guideMm.some((end, i) => (i > 0 || cliff.closed) && crossesInterior([cliff.guideMm.at(i - 1)!, end], zone)))) return blocked(cliff.id)
  }
  for (const item of doc.enclosures ?? []) {
    const { shape, centerMm } = item
    if (shape.kind === 'dome') {
      if (zones.get(item.floorId)?.some(zone => footprintInside([centerMm], zone)
        || zone.some((p, i) => distancePointToSegmentMm(centerMm, p, zone[(i + 1) % zone.length]).distMm <= shape.radiusMm))) return blocked(item.id)
    } else if (overlaps(item.floorId, rotatedBox(centerMm, shape.widthMm,
      shape.kind === 'vault' ? shape.lengthMm : shape.depthMm, item.rotationDeg))) return blocked(item.id)
  }
}

function district(doc: WorldDocumentV2, key: string) {
  const rule = doc.districts?.find(item => item.areaId === key || item.id === key)
  const ground = doc.terrainAreas.find(item => item.id === (rule?.areaId ?? key) && item.kind === 'ground')
  if (rule?.domain?.kind === 'outline') return {
    key: rule.areaId, rule, ground, floorId: rule.floorId, ring: rule.domain.polygonMm,
    layerId: rule.domain.layerId, visibility: rule.domain.visibility ?? 'public', spaceId: rule.domain.spaceId,
    elevationMm: rule.domain.elevationMm ?? ground?.elevationMm ?? doc.floors.find(floor => floor.id === rule.floorId)?.elevationMm,
  }
  if (ground) return { key: ground.id, rule, ground, floorId: ground.floorId, ring: ground.polygonMm,
    layerId: ground.layerId, visibility: ground.visibility, spaceId: ground.spaceId, elevationMm: ground.elevationMm }
}

function bindTransferred(doc: WorldDocumentV2, sourceKey: string, targetKey: string, selected: Set<string>, rings: PointMm[][],
  move: (point: PointMm) => PointMm) {
  const source = doc.districts?.find(item => item.areaId === sourceKey)
  const target = doc.districts?.find(item => item.areaId === targetKey)
  if (!source) return
  for (const member of source.members) {
    const selectedMember = member.entityId ? selected.has(member.entityId)
      : member.clearedAnchorMm && rings.some(ring => footprintInside([member.clearedAnchorMm!], ring))
    if (!selectedMember) continue
    if (!target) return reject('目标区没有活分区规则，无法保留生成成员的绑定。', sourceKey, targetKey)
    const originKey = member.originKey ?? source.originKey ?? source.areaId
    if (target.members.some(other => other.slot === member.slot && (other.originKey ?? target.originKey ?? target.areaId) === originKey)) {
      return reject('源区和目标区包含相同来源的重复槽位。', sourceKey, targetKey)
    }
    const transferred = {
      ...member, originKey, pinned: member.entityId ? true : member.pinned,
      ...(member.clearedAnchorMm && { clearedAnchorMm: move(member.clearedAnchorMm) }),
    }
    delete transferred.seamHeld
    delete transferred.seamEdgeMm
    target.members.push(transferred)
    source.members = source.members.filter(other => other !== member)
  }
}

export function planStructureGraft(doc: WorldDocumentV2, request: StructureGraftRequest): Result {
  if (!safePoint(request.offsetMm) || !Array.isArray(request.lassoMm) || !request.lassoMm.every(safePoint)) {
    return reject('套索与平移须使用安全整数毫米。')
  }
  const source = district(doc, request.sourceAreaId), target = district(doc, request.targetAreaId)
  if (!source || !target || source.key === target.key || source.floorId !== target.floorId)
    return reject('请选择同层的两个独立地表或逻辑分区。', request.sourceAreaId, request.targetAreaId)
  if (source.visibility !== target.visibility || source.elevationMm !== target.elevationMm || source.spaceId || target.spaceId)
    return reject('两个分区须具有相同可见性、高程和可嫁接地表。', source.key, target.key)
  const locked = doc.layers?.find(layer => layer.locked && (layer.id === source.layerId || layer.id === target.layerId))
  if (locked) return reject('源区或目标区位于锁定图层。', locked.id)
  const moving = !!(request.offsetMm.x || request.offsetMm.y)
  const move = translate(request.offsetMm)
  const moveFootprint = ({ x, y }: PointMm) => ({ x: x + request.offsetMm.x, y: y + request.offsetMm.y })
  try {
    if (moving) {
      const unsupported = [source, target].find(area => area.ground?.groundSupport && area.ground.groundSupport.mode !== 'grounded')
      if (unsupported) return reject('嫁接暂不支持独立支撑的源区或目标地表。', unsupported.key)
    }
    const cut = geometry(source.ring, target.ring, request)
    if (!cut.ok) return cut
    const original = cut.transferredMm.map(ring => ring.map(translate({ x: -request.offsetMm.x, y: -request.offsetMm.y })))
    const selected = motion(doc, source.floorId, original, { ...request, sourceAreaId: source.key, targetAreaId: target.key })
    if ('ok' in selected) return selected
    for (const link of request.externalLinks ?? []) {
      if (link.kind === 'door') {
        const door = doc.walls.find(wall => wall.floorId === link.floorId && wall.openings.some(opening => opening.id === link.openingId && opening.kind === 'door'))
        if (!door) return reject('跨图入口须指向有效的同层门。', link.id, ...link.openingId ? [link.openingId] : [])
      } else if (!link.pointMm || !safePoint(link.pointMm) || (moving && (
        (link.floorId === source.floorId && [...original, ...cut.transferredMm].some(ring => footprintInside([link.pointMm!], ring)))
        || selected.nodes.some(node => selected.ids.has(node.id) && node.floorId === link.floorId
          && (node.points?.length ?? 0) > 2 && (footprintInside([link.pointMm!], node.points!) || footprintInside([link.pointMm!], node.points!.map(moveFootprint))))
      ))) return reject('固定跨图落点位于嫁接的原址或落点。', link.id)
    }
    if (moving) {
      const hit = unsupportedSpatial(doc, selected, source.floorId, original, cut.transferredMm, moveFootprint)
        ?? collision(doc, selected, moveFootprint, source.floorId, cut.transferredMm)
      if (hit) return hit
    }
    const next = cloneJsonDocument(doc)
    const bindings = bindTransferred(next, source.key, target.key, selected.ids, original, move)
    if (bindings) return bindings
    if (moving) applyMotion(next, selected.ids, move)
    const update = (key: string, polygonMm: PointMm[]) => {
      const entry = district(next, key)!
      if (entry.rule?.domain?.kind === 'outline') entry.rule.domain.polygonMm = polygonMm
      else entry.ground!.polygonMm = polygonMm
    }
    update(source.key, cut.sourceMm)
    update(target.key, cut.targetMm)
    const result = parseWorldEdit(doc, next)
    const ports = cut.transferredMm.flatMap(ring => extractPublicBoundaryPorts(result, source.floorId, ring))
    return { ok: true, doc: result, movedIds: [...selected.ids], transferredMm: cut.transferredMm, ports }
  } catch {
    return reject('嫁接未能形成有效世界，请检查整数毫米边缘、位置和结构依赖。', source.key, target.key)
  }
}
