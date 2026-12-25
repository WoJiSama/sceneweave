import polygonClipping, { type Polygon } from 'polygon-clipping'
import {
  createWorldIdAllocator, distancePointToSegmentMm, filterWorldForAudience, measurePathDeckMm, pointInPolygonMm,
  type BoundaryPort, type ElasticCavityFiller, type Id, type PathV2, type PointMm, type PropV2,
  type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import { planDistrict } from './district.js'
import { collectFillBlockers, FillClearance, roadHalfWidthMm } from './prop-fill-clearance.js'
import { streetFootprint } from './street-obstacles.js'

type RoadPort = BoundaryPort & { road: PathV2 }
interface RoadConnection {
  road: Omit<PathV2, 'id'>
  sources: Id[]
  step?: PointMm
}

const samePoint = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
const delta = (a: PointMm, b: PointMm) => ({ x: b.x - a.x, y: b.y - a.y })
const cross = (a: PointMm, b: PointMm) => a.x * b.y - a.y * b.x
const at = (a: PointMm, step: PointMm, t: number) => ({ x: a.x + step.x * t, y: a.y + step.y * t })
const rounded = (p: PointMm) => ({ x: Math.round(p.x), y: Math.round(p.y) })
const segments = (ring: PointMm[]) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as const)
const polygon = (ring: PointMm[]): Polygon => [ring.map(({ x, y }) => [x, y])]
function meaningfulArea([outer]: Polygon) {
  const [x0, y0] = outer[0]
  let twiceArea = 0
  for (let i = 1; i < outer.length - 1; i++) {
    const [ax, ay] = outer[i], [bx, by] = outer[i + 1]
    twiceArea += (ax - x0) * (by - y0) - (ay - y0) * (bx - x0)
  }
  // A floating-point subdivision can leave a vanishing sliver on a coincident end cap.
  return Math.abs(twiceArea) > .002
}

function conflict(message: string, conflictIds: Id[]) {
  return Object.assign(new Error(message), { conflictIds: [...new Set(conflictIds)].sort() })
}

function edgeHits(origin: PointMm, ray: PointMm, edges: ReturnType<typeof segments>) {
  return edges.flatMap(([a, b]) => {
    const edge = delta(a, b), det = cross(ray, edge)
    if (det === 0) return []
    const offset = delta(origin, a)
    const u = cross(offset, ray) / det
    return u >= 0 && u <= 1 ? [cross(offset, edge) / det] : []
  })
}

function insideSegment(a: PointMm, b: PointMm, ring: PointMm[], edges: ReturnType<typeof segments>) {
  const direction = delta(a, b)
  const spans = [0, ...edgeHits(a, direction, edges).filter(t => t > 0 && t < 1).sort((x, y) => x - y), 1]
  return !samePoint(a, b) && spans.slice(1).every((end, i) => end === spans[i]
    || pointInPolygonMm(at(a, direction, (end + spans[i]) / 2), ring))
}

function continuationStep(port: RoadPort) {
  const path = port.road.centerlineMm
  const next = path[samePoint(port.pointMm, path[0]) ? 1 : path.length - 2]
  const direction = delta(next, port.pointMm)
  let x = Math.abs(direction.x), y = Math.abs(direction.y)
  while (y) [x, y] = [y, x % y]
  return x ? { x: direction.x / x, y: direction.y / x } : undefined
}

function inwardRoundedEndpoint(port: RoadPort, ray: PointMm, length: number, ring: PointMm[], edges: ReturnType<typeof segments>) {
  if (!Number.isFinite(length)) return
  const point = at(port.pointMm, ray, length)
  const origin = rounded(point)
  // Use the nearest in-cavity grid point if nearest rounding crosses the seam.
  return [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => ({ x: origin.x + dx, y: origin.y + dy })))
    .sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))
    .find(target => insideSegment(port.pointMm, target, ring, edges))
}

function pointsInto(port: RoadPort, target: PointMm) {
  const { x, y } = delta(port.pointMm, target)
  return (port.directionMm.x * x + port.directionMm.y * y) > Math.hypot(x, y) * 710
}

function makeRoad(view: WorldViewV2, centerlineMm: PointMm[], port?: RoadPort): Omit<PathV2, 'id'> {
  return {
    floorId: view.floor.id, kind: 'road', visibility: 'public', centerlineMm,
    widthMm: port?.road.widthMm ?? 2600, elevationMm: port?.elevationMm ?? view.floor.elevationMm,
    material: port?.material ?? 'path-cobble', ...(port?.road.packId && { packId: port.road.packId }),
  }
}

function planConnections(view: WorldViewV2, ports: BoundaryPort[], ring: PointMm[]) {
  const edges = segments(ring)
  const paths = new Map(view.paths.map(path => [path.id, path]))
  const roadPorts: RoadPort[] = []
  const through = new Set<Id>()
  for (const port of ports) {
    const road = paths.get(port.sourceId)
    if (port.kind !== 'road' || road?.kind !== 'road') continue
    if (samePoint(port.pointMm, road.centerlineMm[0]) || samePoint(port.pointMm, road.centerlineMm.at(-1)!)) {
      if (!roadPorts.some(other => other.sourceId === port.sourceId && samePoint(other.pointMm, port.pointMm))) {
        roadPorts.push({ ...port, road })
      }
    } else {
      through.add(road.id)
    }
  }

  const used = new Set<RoadPort>()
  const roads: RoadConnection[] = []
  for (const port of roadPorts) {
    if (used.has(port)) continue
    const partner = roadPorts.filter(other => other.side !== port.side && other.sourceId !== port.sourceId
      && !used.has(other) && other.material === port.material && other.widthMm === port.widthMm
      && other.elevationMm === port.elevationMm && other.road.packId === port.road.packId
      && pointsInto(port, other.pointMm) && pointsInto(other, port.pointMm)
      && insideSegment(port.pointMm, other.pointMm, ring, edges))
      .sort((a, b) => Math.hypot(a.pointMm.x - port.pointMm.x, a.pointMm.y - port.pointMm.y)
        - Math.hypot(b.pointMm.x - port.pointMm.x, b.pointMm.y - port.pointMm.y))[0]
    const step = partner ? undefined : continuationStep(port)
    const ray = step ?? port.directionMm
    const rayLength = Math.hypot(ray.x, ray.y)
    const length = edgeHits(port.pointMm, ray, edges)
      .filter(t => t * rayLength > 1).reduce((nearest, t) => Math.min(nearest, t), Infinity)
    // Preserve the source bearing when an integer point exists along a useful stretch.
    const gridTarget = step && length >= 2 && Number.isFinite(length) ? at(port.pointMm, step, Math.floor(length)) : undefined
    const target = partner?.pointMm ?? gridTarget ?? inwardRoundedEndpoint(port, ray, length, ring, edges)
    if (!target) continue
    used.add(port)
    if (partner) used.add(partner)
    roads.push({ road: makeRoad(view, [port.pointMm, target], port), sources: partner
      ? [port.sourceId, partner.sourceId] : [port.sourceId], ...(gridTarget && { step }) })
  }
  return { roads, through }
}

function villageRoad(view: WorldViewV2, ring: PointMm[]): RoadConnection {
  // The elastic planner emits matching halves in opposite order.
  const axis = ring.slice(0, ring.length / 2).map((p, i) => rounded(at(p, delta(p, ring[ring.length - 1 - i]), .5)))
  const sides = segments(ring).filter((_, i) => i !== ring.length / 2 - 1 && i !== ring.length - 1)
  const clearance = axis.reduce((min, p) => sides.reduce((value, [a, b]) =>
    Math.min(value, distancePointToSegmentMm(p, a, b).distMm), min), Infinity)
  const road = makeRoad(view, axis)
  const widthMm = Math.min(road.widthMm, Math.floor(2 * (clearance - roadHalfWidthMm({ ...road, id: '', widthMm: 0 }))))
  if (widthMm <= 0) throw new Error('新空腔太窄，无法容纳住宅区道路，请加大间距。')
  const insetMm = Math.ceil(roadHalfWidthMm({ ...road, id: '', widthMm }))
  const trimEnd = (a: PointMm, b: PointMm) => {
    const step = delta(a, b)
    return rounded(at(a, step, Math.min(.45, insetMm / Math.hypot(step.x, step.y))))
  }
  const centerlineMm = [trimEnd(axis[0], axis[1]), ...axis.slice(1, -1), trimEnd(axis.at(-1)!, axis.at(-2)!)]
  return { road: { ...road, widthMm, centerlineMm }, sources: [] }
}

function fullBlockers(doc: WorldDocumentV2, floorId: Id, sources: Id[] = []) {
  const blockers = collectFillBlockers({ ...doc, paths: doc.paths.filter(path => !sources.includes(path.id)) }, floorId, 4000)
  if (!blockers) throw new Error('填充区域的障碍物过多，请缩小操作范围。')
  return blockers
}

function widenedDeck(road: PathV2) {
  const corners = measurePathDeckMm({ ...road, widthMm: 2 * roadHalfWidthMm(road) })?.corners
  if (!corners) return []
  return corners.slice(1).map((b, i) => {
    const a = corners[i]
    return [a.left, b.left, b.right, a.right]
  })
}

function deckStaysInside(road: PathV2, ring: PointMm[], sourcePaving: Polygon[]) {
  const edges = segments(ring), cavity = polygon(ring)
  const allowed = polygonClipping.union(cavity, ...sourcePaving)
  const deck = widenedDeck(road)
  return deck.length === road.centerlineMm.length - 1 && deck.every((surface, i) =>
    insideSegment(road.centerlineMm[i], road.centerlineMm[i + 1], ring, edges)
    && !polygonClipping.difference(polygon(surface), allowed).some(meaningfulArea))
}

function fitSoloRoad(road: PathV2, ring: PointMm[], sources: Id[], sourcePaving: Polygon[], step?: PointMm) {
  if (sources.length !== 1 || deckStaysInside(road, ring, sourcePaving)) return road
  const [start, end] = road.centerlineMm, direction = delta(end, start)
  const length = Math.hypot(direction.x, direction.y)
  const unit = step ? Math.hypot(step.x, step.y) : 1
  const retreat = (units: number) => ({
    ...road, centerlineMm: [start, step ? at(end, step, -units) : rounded(at(end, direction, units / length))],
  })
  let near = 0, inside = Math.min(Math.floor(length / unit / 2), Math.ceil(2 * roadHalfWidthMm(road) / unit))
  if (!inside || !deckStaysInside(retreat(inside), ring, sourcePaving)) return road
  while (inside - near > 1) {
    const middle = Math.floor((near + inside) / 2)
    if (deckStaysInside(retreat(middle), ring, sourcePaving)) inside = middle
    else near = middle
  }
  return retreat(inside)
}

function verifyRoad(doc: WorldDocumentV2, road: PathV2, sources: Id[], ring: PointMm[], sourcePaving: Polygon[]) {
  if (!deckStaysInside(road, ring, sourcePaving)) {
    throw conflict('新道路超出空腔，无法安全接续，请调整插块范围。', sources)
  }
  const blockers = fullBlockers(doc, road.floorId, sources)
  const conflicts = new Set<Id>()
  for (const surface of widenedDeck(road)) {
    for (const id of blockers.conflictIds(streetFootprint(surface), 0)) conflicts.add(id)
  }
  if (conflicts.size) throw conflict('新道路与现有结构、遮罩或物件冲突，请调整插块范围。', [...conflicts])
}

function verifyVillage(before: WorldDocumentV2, after: WorldDocumentV2, floorId: Id, ring: PointMm[]) {
  const blockers = fullBlockers(before, floorId)
  const existing = new Set(before.rooms.map(room => room.id))
  const cavity = polygon(ring), boundary = new FillClearance(4000)
  for (const [a, b] of segments(ring)) boundary.add(streetFootprint([a, b]))
  const conflicts = new Set<Id>()
  for (const room of after.rooms) {
    if (existing.has(room.id)) continue
    const footprint = streetFootprint(room.polygonMm)
    const margin = (room.frontage?.roof.overhangMm ?? 0) + 150
    if (polygonClipping.difference(polygon(room.polygonMm), cavity).length || boundary.blocks(footprint, margin)) {
      throw new Error('新住宅或屋檐超出空腔，请加大插块间距。')
    }
    for (const id of blockers.conflictIds(footprint, margin)) conflicts.add(id)
  }
  if (conflicts.size) throw conflict('新住宅与现有结构、遮罩或物件冲突，请调整插块范围。', [...conflicts])
}

function nearbyCanopy(view: WorldViewV2, ports: BoundaryPort[], ring: PointMm[]): PropV2[] {
  const groundPorts = ports.filter(port => port.kind === 'ground')
  const edges = segments(ring)
  return view.props.filter(prop => {
    if (prop.category !== 'pine-tree' && prop.category !== 'broadleaf-tree') return false
    const p = prop.positionMm
    if (pointInPolygonMm(p, ring)) return false
    return groundPorts.some(port => {
      const reach = (port.widthMm ?? 0) / 2 + 3000
      return Math.hypot(p.x - port.pointMm.x, p.y - port.pointMm.y) <= reach
        && edges.some(([a, b]) => distancePointToSegmentMm(p, a, b).distMm <= 3000)
    })
  })
}

export const fillElasticCavity: ElasticCavityFiller = (plan, options, reserved) => {
  const { doc, cavityPolygonMm: ring, ports } = plan
  const requested = options.kind ?? 'auto'
  if (requested === 'blank') return doc
  const ground = doc.terrainAreas.find(area => area.id === plan.cavityGroundId)
  if (!ground) throw new Error('找不到待填充的空腔地面。')
  const view = filterWorldForAudience(doc, 'player', ground.floorId)
  const canopy = requested === 'auto' ? nearbyCanopy(view, ports, ring) : []
  const kind = requested === 'auto' ? (canopy.length ? 'forest' : 'meadow') : requested
  const { roads, through } = planConnections(view, ports, ring)
  let roadId = through.values().next().value
  if (kind === 'village' && !roadId && !roads.length) roads.push(villageRoad(view, ring))

  let next = doc
  const allocate = createWorldIdAllocator(doc, reserved)
  for (const { road: data, sources, step } of roads) {
    const sourcePaving = view.paths.filter(path => sources.includes(path.id)).flatMap(widenedDeck).map(polygon)
    const road = fitSoloRoad({ ...data, id: allocate('elastic-road') }, ring, sources, sourcePaving, step)
    verifyRoad(next, road, sources, ring, sourcePaving)
    next = { ...next, paths: [...next.paths, road] }
    roadId ??= road.id
  }
  const filled = planDistrict(next, {
    areaId: ground.id, kind, side: 'both', density: options.density ?? (canopy.length ? 65 : 50),
    seed: options.seed ?? 1, forestRole: 'backdrop', ...(kind === 'village' && { roadId }),
  }, reserved)
  if (kind === 'village') verifyVillage(next, filled, ground.floorId, ring)
  return filled
}
