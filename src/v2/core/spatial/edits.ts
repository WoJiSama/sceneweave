import type {
  EnclosureV2, EscarpmentV2, FloorV2, Id, PointMm, SpaceMembershipV2, TerrainExcavationV2, WorldDocumentV2,
} from '../world.js'
import { excavationTopMm, footprintInside } from './ownership.js'

export type SpatialFloorOptions = Pick<FloorV2, 'terrainDomain' | 'surfaceHostFloorId' | 'visibility' | 'floatingShell'>
export type SpaceMemberCollection = 'rooms' | 'terrainAreas' | 'paths' | 'walls' | 'props' | 'lights' | 'notes'
  | 'privacyMasks' | 'enclosures' | 'cameraViewpoints' | 'excavations' | 'escarpments'

type Site = SpaceMembershipV2 & { id: Id; floorId: Id; elevationMm?: number; roomId?: Id }

export function islandOwner(doc: WorldDocumentV2, floorId: Id, points: readonly PointMm[], closed = true) {
  if (doc.floors.find(f => f.id === floorId)?.terrainDomain !== 'patches') return
  const candidates = doc.terrainAreas.filter(area => area.floorId === floorId && area.kind === 'ground'
    && !area.spaceId && footprintInside(points, area.polygonMm, closed))
  return candidates.sort((a, b) => b.priority - a.priority || b.elevationMm - a.elevationMm)[0]
}

/** Creation-only intent. Null selects the surface, undefined uses geometry.
 * Only the requested ids participate, never unrelated generated entities. */
export function constructionSites(choice: Id | null | undefined, ids: Id | Id[]) {
  return choice === undefined ? undefined : new Map((Array.isArray(ids) ? ids : [ids]).map(id => [id, choice]))
}

/** Only infer ownership at creation. A later move cannot shed its private owner. */
export function inferNewMembers(before: WorldDocumentV2, doc: WorldDocumentV2, sites?: ReadonlyMap<Id, Id | null>): WorldDocumentV2 {
  if (!sites && !doc.excavations?.length && !doc.floors.some(f => f.terrainDomain === 'patches') && !doc.enclosures?.length) return doc
  const rooms = new Map(doc.rooms.map(room => [room.id, room]))
  const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
  function assign<T extends Site>(item: T, points: readonly PointMm[], closed: boolean): T {
    const site = sites?.get(item.id)
    const owner = item.roomId && rooms.get(item.roomId)?.spaceId
    if (site !== undefined) {
      const cave = site === null ? undefined : doc.excavations?.find(cut => cut.id === site && cut.floorId === item.floorId)
      if (site !== null && !cave) throw new RangeError('选定的洞腔不在当前楼层')
      const inherited = item.spaceId || owner
      if (inherited && inherited !== site && (cave || doc.excavations?.some(c => c.id === inherited))) {
        throw new RangeError('建造位置与所属空间冲突，请切换到对应空间')
      }
    }
    if (item.spaceId) return item
    if (owner) return { ...item, spaceId: owner }
    const datum = floors.get(item.floorId)?.elevationMm ?? 0
    const cuts = site === null ? [] : doc.excavations?.filter(cut => site ? cut.id === site : cut.floorId === item.floorId
      && footprintInside(points, cut.polygonMm, closed)
      && (item.elevationMm === undefined || item.elevationMm === datum
        || (item.elevationMm >= cut.bottomElevationMm && points.every(p => item.elevationMm! < excavationTopMm(cut, p))))) ?? []
    if (cuts.length > 1) throw new RangeError('这里有多层洞腔，请指定所属空间')
    if (cuts.length) {
      const cut = cuts[0]
      return { ...item, spaceId: cut.id,
        ...(item.elevationMm === datum && { elevationMm: cut.bottomElevationMm }) }
    }
    // A ground paint can belong to a tunnel, but is itself a possible
    // island owner. Never make it the owner of itself or of an earlier paint.
    if ('kind' in item && item.kind === 'ground') return item
    const island = islandOwner(doc, item.floorId, points, closed)
    return island ? { ...item, spaceId: island.id } : item
  }
  function additions<T extends Site>(old: T[], items: T[], create: (item: T) => T) {
    if (old === items || !items.length) return items
    const known = new Set(old.map(item => item.id))
    return items.map(item => known.has(item.id) ? item : create(item))
  }
  return {
    ...doc,
    props: additions(before.props, doc.props, p => assign(p, [p.positionMm], false)),
    lights: additions(before.lights, doc.lights, light => assign(light, [light.positionMm], false)),
    notes: additions(before.notes, doc.notes, note => assign(note, [note.positionMm], false)),
    privacyMasks: additions(before.privacyMasks, doc.privacyMasks, mask => assign(mask, mask.polygonMm, true)),
    paths: additions(before.paths, doc.paths, path => assign(path, path.centerlineMm, false)),
    terrainAreas: additions(before.terrainAreas, doc.terrainAreas, area => assign(area, area.polygonMm, true)),
    walls: additions(before.walls, doc.walls, wall => wall.roomIds.length ? wall : assign(wall, [wall.startMm, wall.endMm], false)),
  }
}

export function moveToSpace(doc: WorldDocumentV2, key: SpaceMemberCollection, id: Id, spaceId: Id | null) {
  const rows = doc[key]
  const member = rows?.find(item => item.id === id)
  if (!rows || !member || member.spaceId === (spaceId ?? undefined)) return null
  const spaces = new Map([...doc.terrainAreas, ...doc.excavations ?? [], ...doc.enclosures ?? [], ...doc.escarpments ?? []].map(item => [item.id, item]))
  const privateSpace = (current?: Id): boolean => {
    if (!current) return false
    const space = spaces.get(current)
    return !space || space.visibility === 'gm' || !!doc.floors.some(f => f.id === space.floorId && f.visibility === 'gm')
      || privateSpace(space.spaceId)
  }
  const privateOwner = privateSpace(member.spaceId)
  const change = <T extends SpaceMembershipV2>(row: T) => {
    const item = { ...row }
    if (spaceId) item.spaceId = spaceId
    else delete item.spaceId
    // An explicit transfer out of private space still requires a separate publish action.
    if (privateOwner && 'visibility' in item) return { ...item, visibility: 'gm' as const }
    return item
  }
  if ((key === 'privacyMasks' || key === 'walls') && privateOwner && !privateSpace(spaceId ?? undefined)) {
    throw new RangeError('私有空间的独立墙体和遮罩不能转移到公开空间')
  }
  if (key === 'walls' && doc.walls.find(w => w.id === id)?.roomIds.length) throw new RangeError('请通过房间调整墙的空间归属')
  if (key !== 'rooms') return { ...doc, [key]: rows.map(row => row.id === id ? change(row) : row) }
  if (doc.walls.some(wall => wall.roomIds.includes(id) && wall.roomIds.length > 1)) {
    throw new RangeError('共墙房间不能单独换到其他空间，请先分离共墙')
  }
  return { ...doc,
    rooms: doc.rooms.map(room => room.id === id ? change(room) : room),
    walls: doc.walls.map(wall => wall.roomIds.includes(id) ? change(wall) : wall),
    props: doc.props.map(prop => prop.roomId === id ? change(prop) : prop),
    lights: doc.lights.map(light => light.roomId === id ? change(light) : light),
  }
}

export function inferredHost<T extends TerrainExcavationV2 | EnclosureV2 | EscarpmentV2>(doc: WorldDocumentV2, entity: T): T {
  if (entity.spaceId) return entity
  const island = 'terrainFloorId' in entity
    ? islandOwner(doc, entity.terrainFloorId, [center(entity.polygonMm)])
    : 'guideMm' in entity ? islandOwner(doc, entity.floorId, entity.guideMm, !!entity.closed)
      : islandOwner(doc, entity.floorId, [entity.centerMm])
  return island ? { ...entity, spaceId: island.id } : entity
}

function center(points: PointMm[]) {
  return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length }
}
