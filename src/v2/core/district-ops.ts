import { mergeAdjacentPolygonsMm, partitionPointsAcrossSeamMm, splitPolygonByOpenCurveMm, transferPolygonRegionMm } from './district-geometry.js'
import { boundsCenterMm, boundsOfPointsMm } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { districtForestRole, districtGround, edgeOnRing, type DistrictPlanner } from './district.js'
import { checkCavityRelations, planElasticInsert, type ElasticInsertRequest, type ElasticInsertResult } from './elastic-insert.js'
import { sameJsonValue } from './safe-json.js'
import { createWorldIdAllocator, distancePointToSegmentMm } from './topology.js'
import type { DistrictMemberV2, DistrictV2, Id, PointMm, PropV2, WorldDocumentV2 } from './world.js'

export interface ElasticCavityFillOptions {
  kind?: 'auto' | 'meadow' | 'forest' | 'village' | 'blank'
  seed?: number
  density?: number
}
export type ElasticCavityFiller = (
  plan: Extract<ElasticInsertResult, { ok: true }>, options: ElasticCavityFillOptions, reserved: ReadonlySet<Id>,
) => WorldDocumentV2

export interface MergeDistrictOptions { ruleSource?: 'source' | 'target' }
export interface TransferDistrictOptions { mode?: 'preserve' | 'replan' }
export type DistrictBrushMode = 'erase' | 'restore'
export type DistrictRejection = { ok: false; reason: string; conflictIds?: Id[]; code?: string }
export interface DistrictDependencies {
  reserved: ReadonlySet<Id>
  planner?: DistrictPlanner
  filler?: ElasticCavityFiller
}

function resolve(doc: WorldDocumentV2, id: Id) {
  const district = doc.districts?.find(d => d.areaId === id || d.id === id)
  const ground = district && districtGround(doc, district)
  if (!district || !ground) throw new Error('请选择活分区。')
  if (doc.layers?.some(l => l.id === ground.layerId && l.locked)) throw new Error('分区所在图层已锁定。')
  return { district, ground }
}

function pair(doc: WorldDocumentV2, a: Id, b: Id) {
  const source = resolve(doc, a), target = resolve(doc, b)
  const x = source.ground, y = target.ground
  if (source.district === target.district || x.floorId !== y.floorId || x.visibility !== y.visibility || x.spaceId !== y.spaceId ||
    x.layerId !== y.layerId || x.elevationMm !== y.elevationMm ||
    (source.district.domain?.kind === 'outline') !== (target.district.domain?.kind === 'outline')) {
    throw new Error('请选择同层、同空间、相同可见性和高程的另一分区。')
  }
  return { source, target }
}

function plantShape(p: PropV2): PointMm[] {
  const angle = p.rotationDeg * Math.PI / 180
  const c = Math.cos(angle), s = Math.sin(angle), scale = (p.scale ?? 1) / 2
  const w = p.sizeMm.width * scale, d = p.sizeMm.depth * scale
  return [[w, d], [-w, d], [-w, -d], [w, -d]].map(([x, y]) => ({
    x: Math.round(p.positionMm.x + x * c - y * s), y: Math.round(p.positionMm.y + x * s + y * c),
  }))
}

function positions(doc: WorldDocumentV2, district: DistrictV2) {
  const props = new Map(doc.props.map(p => [p.id, p]))
  const surfaces = new Map([...doc.terrainAreas, ...doc.escarpments ?? [], ...doc.paths].map(item => [item.id, item]))
  return district.members.map(member => {
    if (member.kind === 'terrain' || member.kind === 'escarpment' || member.kind === 'path') {
      const entity = member.entityId && surfaces.get(member.entityId)
      const points = entity && ('guideMm' in entity ? entity.guideMm :
        'centerlineMm' in entity ? entity.centerlineMm : entity.polygonMm)
      const bounds = points && boundsOfPointsMm(points)
      // Preserve each authored surface intact, keyed to one side of the seam.
      return { member, anchorMm: bounds ? boundsCenterMm(bounds) : member.clearedAnchorMm ?? district.anchorMm }
    }
    const prop = member.entityId && props.get(member.entityId)
    if (member.kind !== 'prop' || member.slot.startsWith('street:')) throw new Error('涉及住宅或街道依赖，请使用结构嫁接。')
    const anchorMm = prop ? prop.positionMm : member.clearedAnchorMm
    if (!anchorMm) throw new Error('历史清除槽位没有唯一坐标，无法无损划分。原分区及清除记录已保留。')
    return { member, anchorMm, footprintMm: prop && !member.pinned ? plantShape(prop) : undefined }
  })
}

function assign(doc: WorldDocumentV2, district: DistrictV2, a: PointMm[], b: PointMm[], seam: PointMm[], transfer?: PointMm[][]) {
  const left: DistrictMemberV2[] = [], right: DistrictMemberV2[] = []
  for (const { item, side, seamHeld } of partitionPointsAcrossSeamMm(a, b, seam, positions(doc, district))) {
    const moves = side === 'B' && (!transfer || transfer.some(ring => pointInPolygonMm(item.anchorMm, ring)))
    const ring = moves ? b : a
    let member = item.member
    if (member.seamEdgeMm && !edgeOnRing(member.seamEdgeMm, ring)) {
      const { seamHeld: _held, seamEdgeMm: _edge, ...rest } = member
      member = rest
    }
    if (seamHeld) {
      for (let i = 1; i < seam.length; i++) {
        const edge: [PointMm, PointMm] = [seam[i - 1], seam[i]]
        if (edgeOnRing(edge, a) && edgeOnRing(edge, b) && partitionPointsAcrossSeamMm(a, b, edge, [item])[0].seamHeld) {
          member = { ...member, seamHeld: true, seamEdgeMm: edge }
          break
        }
      }
    }
    // Historical clears outside a shrunken outline remain with their original owner.
    const destination = moves ? right : left
    destination.push(member)
  }
  return { left, right }
}

function withRole(doc: WorldDocumentV2, d: DistrictV2): DistrictV2 {
  if (d.kind !== 'forest' || d.forestRole) return d
  return { ...d, forestRole: districtForestRole(d, new Map(doc.props.map(p => [p.id, p]))) }
}

function shape(d: DistrictV2, polygonMm: PointMm[], members: DistrictMemberV2[], areaId = d.areaId): DistrictV2 {
  return { ...d, areaId, id: areaId === d.areaId ? d.id ?? areaId : areaId, originKey: d.originKey ?? d.areaId,
    domain: d.domain?.kind === 'outline' ? { ...d.domain, polygonMm } : { kind: 'ground', areaId }, members }
}

// A moved or independently edited sibling may have grown a second copy of a slot.
// Retain both bindings without modifying the slot used as input to the seeded generator.
function distinctSlots(doc: WorldDocumentV2, rules: DistrictV2, members: DistrictMemberV2[], deps: DistrictDependencies) {
  const used = new Set<string>()
  let allocate: ReturnType<typeof createWorldIdAllocator> | undefined
  return members.map(member => {
    const key = JSON.stringify([member.originKey ?? rules.originKey ?? rules.areaId, member.slot])
    if (used.has(key)) {
      allocate ??= createWorldIdAllocator(doc, deps.reserved)
      return { ...member, originKey: allocate('district-origin') }
    }
    used.add(key)
    return member
  })
}

export function planSplitDistrict(doc: WorldDocumentV2, areaId: Id, cutCurveMm: PointMm[], deps: DistrictDependencies) {
  const { district, ground } = resolve(doc, areaId)
  if (district.kind === 'village') throw new Error('街道和住宅请使用结构嫁接。')
  areaId = district.areaId
  const split = splitPolygonByOpenCurveMm(ground.polygonMm, cutCurveMm)
  if (!split.ok) return split
  const { pieceA, pieceB, sharedSeamMm } = split
  const newAreaId = createWorldIdAllocator(doc, deps.reserved)('terrain')
  const { left, right } = assign(doc, district, pieceA, pieceB, sharedSeamMm)
  const rules = withRole(doc, district)
  const districts = doc.districts!.flatMap(d => d === district
    ? [shape(rules, pieceA, left), shape(rules, pieceB, right, newAreaId)] : [d])
  const { mapLabel: _label, ...base } = ground
  const terrainAreas = district.domain?.kind === 'outline' ? doc.terrainAreas : doc.terrainAreas.flatMap(a => a.id === areaId
    ? [{ ...a, polygonMm: pieceA }, { ...base, id: newAreaId, polygonMm: pieceB }] : [a])
  return { ...split, newAreaId, doc: { ...doc, districts, terrainAreas } }
}

function compatible(a: DistrictV2, b: DistrictV2) {
  return (a.originKey ?? a.areaId) === (b.originKey ?? b.areaId) && a.seed === b.seed && a.kind === b.kind &&
    a.forestRole === b.forestRole && (a.waterForm ?? 'auto') === (b.waterForm ?? 'auto') &&
    a.plateauHeightMm === b.plateauHeightMm && a.density === b.density && a.side === b.side && sameJsonValue(a.anchorMm, b.anchorMm) &&
    sameJsonValue(a.generationPacks, b.generationPacks)
}

function changes(before: WorldDocumentV2, next: WorldDocumentV2) {
  const a = new Set(before.props.map(p => p.id)), b = new Set(next.props.map(p => p.id))
  return { addedIds: [...b].filter(id => !a.has(id)), removedIds: [...a].filter(id => !b.has(id)) }
}

function replan(doc: WorldDocumentV2, district: DistrictV2, deps: DistrictDependencies, regrow?: { slots: string[] } | { regions: PointMm[][] }) {
  if (!deps.planner) throw new Error('地区规划器尚未就绪。')
  return deps.planner(doc, regrow ? { ...district, regrow } : district, deps.reserved)
}

function owned(m: DistrictMemberV2, from: DistrictV2, to: DistrictV2): DistrictMemberV2 {
  const originKey = m.originKey ?? from.originKey ?? from.areaId
  if (originKey !== (to.originKey ?? to.areaId)) return { ...m, originKey }
  const { originKey: _origin, ...local } = m
  return local
}

export function planMergeDistricts(doc: WorldDocumentV2, a: Id, b: Id, options: MergeDistrictOptions, deps: DistrictDependencies) {
  const { source, target } = pair(doc, a, b)
  const merged = mergeAdjacentPolygonsMm(source.ground.polygonMm, target.ground.polygonMm)
  if (!merged.ok) return merged
  const { polygonMm } = merged
  const first = source.district, second = target.district
  if (first.kind === 'village' || second.kind === 'village') throw new Error('街道和住宅请使用结构嫁接。')
  a = first.areaId
  b = second.areaId
  const sourceRules = withRole(doc, first), targetRules = withRole(doc, second)
  const keep = compatible(sourceRules, targetRules)
  if (!keep && !['source', 'target'].includes(options.ruleSource ?? '')) throw new Error('异源分区合并需要先选择保留哪一侧的规则。')
  const rules = options.ruleSource === 'target' ? second : first
  const removed = new Set<Id>()
  const members = [first, second].flatMap(d => d.members.flatMap(m => {
    if (!keep && d !== rules && !m.pinned && m.entityId) {
      removed.add(m.entityId)
      return []
    }
    const member = owned(m, d, rules)
    if (member.seamEdgeMm && !edgeOnRing(member.seamEdgeMm, polygonMm)) {
      const { seamHeld: _held, seamEdgeMm: _edge, ...rest } = member
      return [rest]
    }
    return [member]
  }))
  const district = { ...shape(rules === first ? sourceRules : targetRules, polygonMm,
    distinctSlots(doc, rules, members, deps), a), id: first.id ?? a }
  const districts = doc.districts!.filter(d => d !== second).map(d => d === first ? district : d)
  const terrainAreas = first.domain?.kind === 'outline' ? doc.terrainAreas :
    doc.terrainAreas.filter(g => g.id !== b).map(g => g.id === a ? { ...g, polygonMm } : g)
  const proposal = { ...doc, districts, terrainAreas: terrainAreas.filter(a => !removed.has(a.id)),
    ...(doc.escarpments && { escarpments: doc.escarpments.filter(c => !removed.has(c.id)) }),
    paths: doc.paths.filter(p => !removed.has(p.id)), props: doc.props.filter(p => !removed.has(p.id)) }
  const next = keep ? proposal : replan(proposal, district, deps)
  return { ...merged, doc: next, ...changes(doc, next) }
}

export function planTransferDistrictRegion(doc: WorldDocumentV2, a: Id, b: Id, lasso: PointMm[],
  options: TransferDistrictOptions, deps: DistrictDependencies) {
  const { source, target } = pair(doc, a, b)
  const transfer = transferPolygonRegionMm(source.ground.polygonMm, target.ground.polygonMm, lasso)
  if (!transfer.ok) return transfer
  const { sourceMm, targetMm, transferredMm } = transfer
  const first = source.district, second = target.district
  if (first.kind === 'village' || second.kind === 'village') throw new Error('街道和住宅请使用结构嫁接。')
  a = first.areaId
  b = second.areaId
  const seam = [...sourceMm, sourceMm[0]]
  const { left, right } = assign(doc, first, sourceMm, targetMm, seam, transferredMm)
  const removed = new Set<Id>()
  const moved = right.flatMap(m => {
    if (options.mode === 'replan' && !m.pinned && m.entityId) {
      removed.add(m.entityId)
      return []
    }
    return [owned(m, first, second)]
  })
  const src = shape(withRole(doc, first), sourceMm, left)
  // A previously held tree on the receiving side may now stand entirely inside it.
  const existing = second.members.some(m => m.seamHeld)
    ? assign(doc, second, targetMm, sourceMm, seam, []).left : second.members
  const dest = shape(withRole(doc, second), targetMm, distinctSlots(doc, second, [...existing, ...moved], deps))
  const districts = doc.districts!.map(d => d === first ? src : d === second ? dest : d)
  const terrainAreas = first.domain?.kind === 'outline' ? doc.terrainAreas : doc.terrainAreas.map(g =>
    g.id === a ? { ...g, polygonMm: sourceMm } : g.id === b ? { ...g, polygonMm: targetMm } : g)
  const proposal = { ...doc, districts, terrainAreas, props: doc.props.filter(p => !removed.has(p.id)) }
  const next = options.mode === 'replan' ? replan(proposal, dest, deps, { regions: transferredMm }) : proposal
  return { ...transfer, transferredMm, doc: next, ...changes(doc, next) }
}

export function planDistrictBrush(doc: WorldDocumentV2, areaId: Id, points: PointMm[], radiusMm: number,
  mode: DistrictBrushMode, deps: DistrictDependencies) {
  const { district } = resolve(doc, areaId)
  if (!Number.isSafeInteger(radiusMm) || radiusMm <= 0 || !points.length ||
    points.some(p => !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y)) || !['erase', 'restore'].includes(mode)) {
    throw new Error('请设置有效的笔径与画笔位置。')
  }
  const props = new Map(doc.props.map(p => [p.id, p]))
  const removed = new Set<Id>()
  const slots: string[] = []
  const foreignRegions: PointMm[][] = []
  const members = district.members.flatMap(m => {
    if (m.pinned || m.kind !== 'prop' || !/^(plant|tree):/.test(m.slot)) return [m]
    const position = m.entityId ? props.get(m.entityId)?.positionMm : m.clearedAnchorMm
    if (!position || !points.some((p, i) => i ? distancePointToSegmentMm(position, points[i - 1], p).distMm <= radiusMm
      : Math.hypot(position.x - p.x, position.y - p.y) <= radiusMm)) return [m]
    if (mode === 'restore') {
      if (m.entityId) return [m]
      if (m.originKey) {
        // Foreign grids need not align with this district. Refill the erased neighbourhood under its current rules.
        const { x, y } = position
        foreignRegions.push([{ x: x - radiusMm, y }, { x, y: y - radiusMm }, { x: x + radiusMm, y }, { x, y: y + radiusMm }])
      } else slots.push(m.slot)
      return []
    }
    if (!m.entityId) return [m]
    removed.add(m.entityId)
    return [{ kind: m.kind, slot: m.slot, ...(m.originKey && { originKey: m.originKey }), clearedId: m.entityId, clearedAnchorMm: position }]
  })
  if (!removed.size && members.length === district.members.length) throw new Error('笔触内没有可处理的自动植被。')
  const updated = { ...withRole(doc, district), members }
  const proposal = { ...doc, props: doc.props.filter(p => !removed.has(p.id)),
    districts: doc.districts!.map(d => d === district ? updated : d) }
  let next: WorldDocumentV2 = slots.length ? replan(proposal, updated, deps, { slots }) : proposal
  if (foreignRegions.length) next = replan(next, updated, deps, { regions: foreignRegions })
  return { ok: true as const, doc: next, ...changes(doc, next) }
}

export function planElasticStrip(doc: WorldDocumentV2, request: ElasticInsertRequest, options: ElasticCavityFillOptions,
  deps: DistrictDependencies): ElasticInsertResult {
  const result = planElasticInsert(doc, options.kind === 'blank' ? { ...request, fillCompatibleGround: false } : request, deps.reserved)
  if (!result.ok || !result.cavityGroundId) return result
  if (!deps.filler) {
    if (options.kind && options.kind !== 'auto') throw new Error('空腔填充器尚未就绪。')
    return result
  }
  try {
    const filled = deps.filler(result, options, deps.reserved)
    return checkCavityRelations(result.doc, filled, request.floorId) ?? { ...result, doc: filled }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    const ids = 'conflictIds' in error && Array.isArray(error.conflictIds) ? error.conflictIds : []
    return { ok: false, code: 'post-move-collision', reason: error.message, conflictIds: ids.filter(id => typeof id === 'string') }
  }
}
