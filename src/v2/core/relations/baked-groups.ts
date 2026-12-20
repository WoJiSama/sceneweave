import { filterWorldForAudience } from '../audience.js'
import { sameJsonValue } from '../safe-json.js'
import { createWorldIdAllocator } from '../topology.js'
import type { Id, PropV2, RoomV2, TerrainAreaV2, WorldDocumentV2, WorldViewV2 } from '../world.js'
import { applyPinDerivedRelation, applyUnpinDerivedRelation, openingWorldCenter, sameDerivedPlacement } from './commands.js'
import { joinedPropIds } from './prop-joints.js'

export type RelationGroupRef = { kind: 'prop' | 'terrain' | 'room'; id: Id }

function member(doc: WorldDocumentV2, ref: RelationGroupRef) {
  const items = ref.kind === 'prop' ? doc.props : ref.kind === 'room' ? doc.rooms : doc.terrainAreas
  return items.find(item => item.id === ref.id)
}

function groupOf(item: PropV2 | RoomV2 | TerrainAreaV2) {
  return 'category' in item ? item.bakedJoinGroup : item.bakedWaterGroup
}

/** Every fragment of a split source belongs to the same editable entity. A
 * fall links the two water regions, and a pier links its room to all its bays. */
export function relationGroupIds(view: WorldViewV2, ref: RelationGroupRef): Id[] {
  if (ref.kind === 'prop') return joinedPropIds(view, ref.id)
  const links = new Map<Id, Id[]>()
  const link = (a: Id, b: Id) => {
    const edges = links.get(a)
    if (edges) edges.push(b)
    else links.set(a, [b])
  }
  for (const record of view.derivedRelations?.records ?? []) {
    if (record.kind !== 'water-merge' && record.kind !== 'waterfall' && record.kind !== 'waterfront-pier') continue
    const [first, ...rest] = record.sourceIds
    for (const id of rest) {
      link(first, id)
      link(id, first)
    }
  }
  const ids = new Set([ref.id])
  for (const id of ids) for (const other of links.get(id) ?? []) ids.add(other)
  return [...ids].sort()
}

function placement(view: WorldViewV2, ref: RelationGroupRef) {
  const ids = relationGroupIds(view, ref)
  const selected = new Set(ids)
  if (ref.kind === 'prop') return { ids, joints: view.props.filter(p => selected.has(p.id)).map(p => [p.id, p.joint]) }
  const water = view.derivedRelations
  return {
    ids,
    regions: water?.waterRegions?.filter(region => region.sourceIds.some(id => selected.has(id))),
    falls: water?.falls?.filter(fall => selected.has(fall.highSourceId) || selected.has(fall.lowSourceId)),
    piers: water?.waterfronts?.filter(pier => selected.has(pier.roomId)),
  }
}

function grouped<T extends PropV2 | RoomV2 | TerrainAreaV2>(item: T, group?: Id): T {
  const next = { ...item }
  if ('category' in next) {
    if (group) next.bakedJoinGroup = group
    else delete next.bakedJoinGroup
  } else {
    if (group) next.bakedWaterGroup = group
    else delete next.bakedWaterGroup
  }
  return next
}

export function applyRelationGroup(
  doc: WorldDocumentV2, ref: RelationGroupRef, release: boolean, reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | string {
  const source = member(doc, ref)
  if (!source) return '找不到要调整的组合成员'
  const current = groupOf(source)
  if (release !== !!current) return '组合已经改变，请重新选择'
  const { floorId, visibility } = source
  const gm = release ? undefined : filterWorldForAudience(doc, 'gm', floorId)
  const cluster = gm && placement(gm, ref)
  const ids = new Set(cluster?.ids)
  const chosen = (item: PropV2 | RoomV2 | TerrainAreaV2) => item.floorId === floorId &&
    (release ? groupOf(item) === current : ids.has(item.id))
  const members = ref.kind === 'prop' ? doc.props.filter(chosen) : [...doc.rooms.filter(chosen), ...doc.terrainAreas.filter(chosen)]
  if (members.some(item => doc.layers?.some(layer => layer.id === item.layerId && layer.locked))) return '组合中有锁定的图层，请先解锁'
  const group = release ? undefined : createWorldIdAllocator(doc, reservedIds)('relation-group')
  let next = doc
  if (gm && cluster) {
    if (ids.size < 2 || members.length !== ids.size) return '当前没有可固化的连通组合'
    if (members.some(groupOf)) return '请先解除已有固定组合'
    if (members.some(item => item.visibility !== visibility)) return '无法将公开和仅主持人可见的对象固化在一起'
    const player = visibility === 'public' ? filterWorldForAudience(doc, 'player', floorId) : undefined
    if (player && !sameJsonValue(cluster, placement(player, ref))) return '玩家看不到完整组合，无法固定为公开对象'
    // A pier built at an automatic exterior door would disappear with the
    // master switch. Materialize just that door in the same undoable edit.
    const entrances = new Map(gm.derivedRelations?.waterfronts?.filter(pier => ids.has(pier.roomId) && pier.entrances.length)
      .map(pier => [pier.roomId, pier.entrances]))
    for (const record of gm.derivedRelations?.records ?? []) {
      if (record.kind !== 'room-road-door' || !entrances.has(record.intentOwner.id)) continue
      const wall = gm.walls.find(w => w.id === record.wallId)
      const opening = wall?.openings.find(door => door.id === record.entityId)
      if (!wall || !opening) return '找不到挑台入口'
      // A different hand-placed door on this room may be the only one over
      // water. Allow for rounding the two endpoints of a diagonal threshold.
      const center = openingWorldCenter(wall, opening.centerOffsetMm)
      if (!center || !entrances.get(record.intentOwner.id)?.some(({ startMm, endMm }) =>
        Math.hypot((startMm.x + endMm.x) / 2 - center.x, (startMm.y + endMm.y) / 2 - center.y) <= 2)) continue
      if (wall.roomIds.length !== 1 || wall.roomIds[0] !== record.intentOwner.id) return '无法确定挑台入口的归属'
      if (player && !sameDerivedPlacement(record, gm, player)) return '玩家看不到挑台入口，无法固定为公开对象'
      const fixed = applyPinDerivedRelation(next, record, gm, undefined, reservedIds, group)
      if (!fixed) return '无法固定挑台入口，请检查墙体和图层锁定'
      next = fixed.doc
    }
  } else if (ref.kind !== 'prop') {
    const restored = new Set<Id>()
    for (const wall of doc.walls) {
      if (wall.floorId !== floorId) continue
      for (const door of wall.openings) {
        const pin = door.pinnedSource
        if (!pin || pin.kind !== 'room' || pin.bakedWaterGroup !== current || !wall.roomIds.includes(pin.id) ||
          !doc.rooms.some(room => room.id === pin.id && chosen(room)) || pin.key !== 'room-door:' + pin.id) continue
        if (restored.has(pin.id)) return '挑台入口有多个副本，请先检查'
        const free = applyUnpinDerivedRelation(next, { kind: 'room', id: pin.id }, pin.key, { kind: 'opening', id: door.id, wallId: wall.id })
        if (!free) return '无法解除挑台入口，请检查图层锁定'
        restored.add(pin.id)
        next = free
      }
    }
  }
  const update = <T extends PropV2 | RoomV2 | TerrainAreaV2>(item: T) => chosen(item) ? grouped(item, group) : item
  return ref.kind === 'prop' ? { ...next, props: next.props.map(update) }
    : { ...next, rooms: next.rooms.map(update), terrainAreas: next.terrainAreas.map(update) }
}
