import type { PointMm, PropV2, WorldViewV2 } from '../world.js'
import { acceptsPropRelationGeometry, isMountablePropModule, propModuleKind } from './prop-types.js'
import type { JoinablePropModuleKindV2, PropEndV2, PropJointV2, PropJoinEndV2, ResolvedPropV2 } from './prop-types.js'
import { along, compareId, cross, difference, dot, hull, isCovered, leftNormal, round, touchesLine } from './prop-relation-geometry.js'
import { createGroundSamplerMm } from './ground.js'
import { resolvePropMounts } from './mounts.js'
import type { DerivedRelationRecordV2, ResolvedRelationsConfigV2 } from './types.js'

const searchMm = 420
const cellSize = 500
const straightDot = Math.cos(Math.PI / 36)
const cornerDot = Math.sin(Math.PI / 30)
type Endpoint = {
  prop: PropV2
  kind: JoinablePropModuleKindV2
  end: PropEndV2
  at: PointMm
  direction: PointMm
  across: PointMm
  width: number
  depth: number
  base: number
  height: number
}
type Pair = {
  a: Endpoint; b: Endpoint; key: string; turn: PropJoinEndV2['turn']; distance: number; error: number; gapMm: number
  trimA: number; trimB: number; edgeA: [PointMm, PointMm]; edgeB: [PointMm, PointMm]; outer?: PointMm
}

const magnitude = (p: PointMm) => Math.hypot(p.x, p.y)
const same = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y

function endpoints(prop: PropV2, kind: JoinablePropModuleKindV2, base: number): Endpoint[] {
  const scale = prop.scale ?? 1
  const width = prop.sizeMm.width * scale, depth = prop.sizeMm.depth * scale, height = prop.sizeMm.height * scale
  const yaw = prop.rotationDeg * Math.PI / 180
  const axis = { x: Math.cos(yaw), y: Math.sin(yaw) }, normal = leftNormal(axis)
  const across = prop.mirrored ? { x: -normal.x, y: -normal.y } : normal
  return (['start', 'end'] as const).map(end => {
    const sign = end === 'start' ? -1 : 1
    return { prop, kind, end, at: along(prop.positionMm, axis, width / 2 * sign),
      direction: { x: axis.x * sign, y: axis.y * sign }, across, width, depth, base, height }
  })
}

function cap(port: Endpoint, trim: number): [PointMm, PointMm] {
  const at = along(port.at, port.direction, -trim)
  return [round(along(at, port.across, -port.depth / 2)), round(along(at, port.across, port.depth / 2))]
}

function match(a: Endpoint, b: Endpoint): Pair | undefined {
  if (a.prop.bakedJoinGroup !== b.prop.bakedJoinGroup) return
  if (a.prop.id === b.prop.id || a.kind !== b.kind || Math.abs(a.base - b.base) > 24 || Math.abs(a.height - b.height) > 32
    || Math.min(a.depth, b.depth) / Math.max(a.depth, b.depth) < .72) return
  const gap = difference(b.at, a.at), facing = dot(a.direction, b.direction)
  const distance = magnitude(gap)
  if (distance > Math.min(searchMm, Math.min(a.width, b.width) * .34)) return
  const key = JSON.stringify(['prop-joint', [a.prop.id, a.end], [b.prop.id, b.end]])
  if (facing <= -straightDot) {
    const advance = dot(gap, a.direction)
    const sideways = Math.abs(cross(gap, a.direction))
    if (advance < -Math.min(80, a.width * .06, b.width * .06) || sideways > Math.min(70, a.depth * .12, b.depth * .12)) return
    const trimA = Math.round(Math.max(0, -advance / 2)), trimB = Math.round(Math.max(0, -advance - trimA))
    return { a, b, key, turn: 'straight', distance, error: 1 + facing, gapMm: Math.round(Math.max(0, advance)),
      trimA, trimB, edgeA: cap(a, trimA), edgeB: cap(b, trimB) }
  }
  if (Math.abs(facing) > cornerDot) return
  const transfer = cross(a.direction, b.direction)
  const toCornerA = cross(gap, b.direction) / transfer, toCornerB = cross(gap, a.direction) / transfer
  // The two cross-sections have to sit beyond each other's interior faces. At
  // near-right angles solve the coupled inner offsets instead of letting the
  // end of a skewed section protrude into the neighboring body.
  const sine = Math.abs(transfer)
  const innerA = (b.depth + facing * a.depth) / (2 * sine)
  const innerB = (a.depth + facing * b.depth) / (2 * sine)
  const trimA = Math.round(innerA - toCornerA), trimB = Math.round(innerB - toCornerB)
  // Half of each original module must survive when it serves a corner on both ends.
  if (trimA < -85 || trimB < -85 || trimA >= a.width * .43 || trimB >= b.width * .43) return
  const corner = along(a.at, a.direction, toCornerA)
  const sideA = along(corner, a.across, Math.sign(dot(a.across, b.direction)) * a.depth / 2)
  const sideB = along(corner, b.across, Math.sign(dot(b.across, a.direction)) * b.depth / 2)
  const outer = along(sideA, a.direction, cross(difference(sideB, sideA), b.direction) / transfer)
  return { a, b, key, turn: 'corner', distance, error: Math.abs(facing), gapMm: Math.round(distance),
    trimA, trimB, edgeA: cap(a, trimA), edgeB: cap(b, trimB), outer }
}

function wallBlocks(view: WorldViewV2, pair: Pair, polygon: PointMm[]) {
  return view.walls.some(wall => wall.floorId === view.floor.id && wall.blocksMovement && wall.heightMm > 0
    && wall.elevationMm < Math.max(pair.a.base + pair.a.height, pair.b.base + pair.b.height)
    && wall.elevationMm + wall.heightMm > Math.min(pair.a.base, pair.b.base)
    && touchesLine(polygon, wall.startMm, wall.endMm, wall.thicknessMm / 2))
}

function candidatePairs(view: WorldViewV2, ground: (p: PointMm) => number, automatic: boolean): Pair[] {
  const buckets = new Map<string, Endpoint[]>(), pairs: Pair[] = []
  const stable = view.props.toSorted((a, b) => compareId(a.id, b.id))
  for (const prop of stable) {
    const kind = propModuleKind(prop)
    if (!prop.bakedJoinGroup && (!automatic || prop.autoJoin === false)) continue
    if (prop.airborne || !kind || isMountablePropModule(kind) || prop.floorId !== view.floor.id || !acceptsPropRelationGeometry(prop)) continue
    if (view.audience === 'player' && prop.visibility !== 'public') continue
    const terrain = prop.roomId ? 0 : ground(prop.positionMm) - view.floor.elevationMm
    for (const port of endpoints(prop, kind, prop.elevationMm + terrain)) {
      const x = Math.floor(port.at.x / cellSize), y = Math.floor(port.at.y / cellSize)
      for (let row = y - 1; row <= y + 1; row++) for (let col = x - 1; col <= x + 1; col++) {
        for (const other of buckets.get(`${col}/${row}`) ?? []) {
          const candidate = match(other, port)
          if (candidate) pairs.push(candidate)
        }
      }
      const key = `${x}/${y}`
      const bucket = buckets.get(key)
      if (bucket) bucket.push(port)
      else buckets.set(key, [port])
    }
  }
  return pairs.sort((a, b) => a.distance - b.distance || a.error - b.error || compareId(a.key, b.key))
}

function resolveJoints(view: WorldViewV2, ground: (p: PointMm) => number, automatic: boolean) {
  const joins = new Map<string, PropJointV2>(), records: DerivedRelationRecordV2[] = []
  function link(local: Endpoint, end: PropJoinEndV2) {
    const joint = joins.get(local.prop.id) ?? { kind: local.kind, axis: 'x', ends: {} }
    joint.ends[local.end] = end
    joins.set(local.prop.id, joint)
  }
  for (const pair of candidatePairs(view, ground, automatic)) {
    const { a, b, key, turn, gapMm, edgeA, edgeB, trimA, trimB, outer } = pair
    if (joins.get(a.prop.id)?.ends[a.end] || joins.get(b.prop.id)?.ends[b.end]) continue
    const polygon = hull([...edgeA, ...edgeB, ...(outer ? [outer] : [])])
    if (isCovered(view, polygon) || isCovered(view, [round(a.at), round(b.at)]) || wallBlocks(view, pair, polygon)) continue
    const exposedEdgesMm: [PointMm, PointMm][] = []
    if (polygon.length >= 3) for (const [index, start] of polygon.entries()) {
      const end = polygon[(index + 1) % polygon.length]
      if (![edgeA, edgeB].some(([u, v]) => same(start, u) && same(end, v) || same(start, v) && same(end, u))) exposedEdgesMm.push([start, end])
    }
    const shared = { relationKey: key, turn, gapMm }
    link(a, { ...shared, peerId: b.prop.id, peerEnd: b.end, owner: true, trimMm: trimA, edgeMm: edgeA,
      ...(polygon.length >= 3 && { polygonMm: polygon, exposedEdgesMm }) })
    link(b, { ...shared, peerId: a.prop.id, peerEnd: a.end, owner: false, trimMm: trimB, edgeMm: edgeB })
    records.push({ key, kind: 'prop-joint', entityId: a.prop.id, sourceIds: [a.prop.id, b.prop.id],
      intentOwner: { kind: 'prop', id: a.prop.id }, mode: turn })
  }
  return { joins, records }
}

export function resolvePropRelations(view: WorldViewV2, config: ResolvedRelationsConfigV2): { props: ResolvedPropV2[]; records: DerivedRelationRecordV2[] } {
  const join = config.autoPropJoin || view.props.some(prop => prop.bakedJoinGroup)
  if (!config.enabled || (!join && !config.autoMount)) return { props: view.props, records: [] }
  const hidden = new Set(view.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  const visible = (entity: { layerId?: string }) => entity.layerId === undefined || !hidden.has(entity.layerId)
  const active = hidden.size ? { ...view, props: view.props.filter(visible), walls: view.walls.filter(visible), paths: view.paths.filter(visible),
    rooms: view.rooms.filter(visible), terrainAreas: view.terrainAreas.filter(visible) } : view
  if (!active.props.some(prop => propModuleKind(prop))) return { props: view.props, records: [] }
  const ground = createGroundSamplerMm(active)
  const joints = join ? resolveJoints(active, ground, config.autoPropJoin) : undefined
  const mounts = config.autoMount ? resolvePropMounts(active, ground) : undefined
  const props = view.props.map(prop => {
    const mount = mounts?.props.get(prop.id), joint = joints?.joins.get(prop.id)
    return mount ?? (joint ? { ...prop, joint } : prop)
  })
  return { props, records: [...joints?.records ?? [], ...mounts?.records ?? []] }
}

export function joinedPropIds(view: WorldViewV2, id: string): string[] {
  const props = new Map(view.props.map(prop => [prop.id, prop]))
  if (!props.has(id)) return []
  const result = new Set([id]), frontier = [id]
  while (frontier.length) {
    const prop = props.get(frontier.pop()!)
    for (const end of Object.values(prop?.joint?.ends ?? {})) {
      if (!end || result.has(end.peerId) || !props.has(end.peerId)) continue
      result.add(end.peerId)
      frontier.push(end.peerId)
    }
  }
  return [...result].sort(compareId)
}
