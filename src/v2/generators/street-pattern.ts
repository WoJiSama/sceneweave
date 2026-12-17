import {
  insertBuildingStamp, isLayerLocked, measurePathDeckMm, pointInPolygonMm, removeRoomFromTopology,
  sameJsonValue, streetPatternAssets, streetPatternSchema,
  type DistrictEdit, type DistrictMemberV2, type DistrictV2, type Id, type PathV2, type PointMm, type PropV2,
  type StreetPatternHouseV2, type StreetPatternPropV2, type StreetPatternV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { collectFillBlockers, propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { at, roadFrame, roundPoint, stableHash, type RoadFrame } from './street-layout.js'
import { streetFootprint } from './street-obstacles.js'

type Accept = (shape: ReturnType<typeof streetFootprint>, inset?: number) => boolean
type Allocate = (kind: string) => string
type Source = DistrictEdit['sourceStreet']

/** Remap only collisions. A template may refer to art that is not currently placed. */
export function installStreetPattern(doc: WorldDocumentV2, edit: DistrictEdit, allocate: Allocate) {
  const pattern = streetPatternSchema.parse(edit.pattern)
  const assets = { ...doc.assets }
  const aliases = new Map<string, string>()
  for (const id of streetPatternAssets(pattern)) {
    const asset = edit.patternAssets && Object.hasOwn(edit.patternAssets, id) ? edit.patternAssets[id] : doc.assets[id]
    if (!asset?.dataUrl || asset.id !== id) throw new Error('缺少街道样板所需的素材。')
    if (Object.hasOwn(assets, id) && !sameJsonValue(assets[id], asset)) {
      let key = allocate('street-art')
      while (Object.hasOwn(assets, key) || Object.hasOwn(edit.patternAssets ?? {}, key)) key = allocate('street-art')
      aliases.set(id, key)
      assets[key] = { ...asset, id: key }
    } else assets[id] = asset
  }
  if (aliases.size) {
    for (const house of pattern.houses) {
      const id = house.floorTextureAssetId
      if (id) house.floorTextureAssetId = aliases.get(id) ?? id
    }
    for (const prop of [...pattern.scenery.map(s => s.prop), ...pattern.houses.flatMap(h => h.furniture)]) {
      for (const key of ['modelAssetId', 'textureAssetId', 'sideTextureAssetId'] as const) {
        const id = prop[key]
        if (id) prop[key] = aliases.get(id) ?? id
      }
    }
  }
  return { pattern, assets }
}

const keyFor = (pattern: StreetPatternV2, type: string, index: number, repeat: number) =>
  ['street', pattern.id, type, index, repeat].join(':')

export function adoptStreet(doc: WorldDocumentV2, d: DistrictV2, pattern: StreetPatternV2, source: NonNullable<Source>) {
  if (source.roomIds.length !== pattern.houses.length || source.propIds.length !== pattern.scenery.length) {
    throw new Error('原街道与样板不一致，请重新框选。')
  }
  const claimed = new Set(doc.districts?.filter(other => other.areaId !== d.areaId).flatMap(other => other.members.map(m => m.entityId)))
  const members: DistrictMemberV2[] = []
  const add = (id: string, kind: 'room' | 'prop', index: number) => {
    if (claimed.has(id)) throw new Error('街景已属于另一个地区。请在原地区使用，或换一块空地。')
    const entity = kind === 'room' ? doc.rooms.find(r => r.id === id) : doc.props.find(p => p.id === id)
    if (!entity || entity.floorId !== d.floorId || entity.visibility !== 'public' || isLayerLocked(doc, entity.layerId)) {
      throw new Error('原街道已改变，请重新框选。')
    }
    members.push({ kind, slot: keyFor(pattern, kind === 'room' ? 'house' : 'prop', index, 0), entityId: id, pinned: true })
    claimed.add(id)
  }
  source.roomIds.forEach((id, i) => add(id, 'room', i))
  source.propIds.forEach((id, i) => add(id, 'prop', i))
  return members
}

/** Keep unchanged lots verbatim. Only unedited, generated buildings own disposable furniture. */
export function retainStreet(
  doc: WorldDocumentV2, prior: DistrictV2, d: DistrictV2, edit: DistrictEdit, fits: Accept, linked: ReadonlySet<Id>,
) {
  const sameStreet = sameJsonValue(prior.pattern, d.pattern) && prior.roadId === d.roadId && prior.seed === d.seed
  const road = doc.paths.find(p => p.id === d.roadId)
  const old = edit.previousRoad
  const continued = !old || (road && old.widthMm === road.widthMm && road.centerlineMm.length >= old.centerlineMm.length &&
    old.centerlineMm.every((p, i) => {
      const end = i === old.centerlineMm.length - 1
      const next = road.centerlineMm[i]
      if (next.x === p.x && next.y === p.y) return true
      if (!end) return false
      const a = old.centerlineMm[i - 1], dx = p.x - a.x, dy = p.y - a.y
      return dx * (next.x - p.x) + dy * (next.y - p.y) >= 0 &&
        Math.abs(dx * (next.y - p.y) - dy * (next.x - p.x)) < Math.hypot(dx, dy)
    }))
  const adopted = new Set(d.members.map(m => m.entityId))
  const adoptedSlots = new Set(d.members.map(m => m.slot))
  const rooms = new Map(doc.rooms.map(r => [r.id, r]))
  const props = new Map(doc.props.map(p => [p.id, p]))
  const areas = new Map(doc.terrainAreas.map(a => [a.id, a]))
  const removed = new Set<Id>()
  const removeRooms: Id[] = []
  const protectedHouses = new Set<string>()
  const entries = prior.members.filter(m => m.slot.startsWith('street:'))
  for (const member of entries) {
    const id = member.entityId
    if (member.kind !== 'room' || !id || adopted.has(id)) continue
    const room = rooms.get(id)
    if (!room) continue
    if (member.pinned || linked.has(id) || isLayerLocked(doc, room.layerId) ||
      doc.walls.some(w => w.roomIds.includes(id) && (w.roomIds.length > 1 || isLayerLocked(doc, w.layerId))) ||
      doc.props.some(p => p.roomId === id ? isLayerLocked(doc, p.layerId) :
        !p.token && !p.roomId && p.floorId === room.floorId && pointInPolygonMm(p.positionMm, room.polygonMm)) ||
      doc.lights.some(p => p.roomId === id || (p.floorId === room.floorId && pointInPolygonMm(p.positionMm, room.polygonMm)))) {
      protectedHouses.add(member.slot)
    }
  }
  for (const member of entries) {
    const id = member.entityId
    if (id && adopted.has(id)) continue
    if (adoptedSlots.has(member.slot)) throw new Error('原街区已有同名位置，请重新制作样板。')
    const houseKey = member.slot.replace(':yard:', ':house:')
    const fixed = member.pinned || protectedHouses.has(houseKey)
    if (!id || fixed) {
      d.members.push(fixed && id ? { ...member, pinned: true } : member)
      continue
    }
    const entity = member.kind === 'room' ? rooms.get(id) : member.kind === 'yard' ? areas.get(id) : props.get(id)
    if (!entity) continue
    const inside = 'positionMm' in entity ? fits(propShape(entity)) : fits(streetFootprint(entity.polygonMm))
    const index = Number(member.slot.split(':')[3])
    const offset = member.slot.split(':')[2] === 'lamp' ? undefined :
      member.kind === 'prop' ? prior.pattern?.scenery[index]?.prop.positionMm : prior.pattern?.houses[index]?.positionMm
    const sideMatches = d.side === 'both' || (!offset ? d.side === prior.side : (offset.y < 0) === (d.side === 'left'))
    if (isLayerLocked(doc, entity.layerId)) d.members.push({ ...member, pinned: true })
    else if (sameStreet && continued && inside && sideMatches) d.members.push(member)
    else if (member.kind === 'room') removeRooms.push(id)
    else removed.add(id)
  }
  if (!removed.size && !removeRooms.length) return doc
  const dropRooms = new Set(removeRooms)
  doc = { ...doc, props: doc.props.filter(p => !removed.has(p.id) && !(p.roomId && dropRooms.has(p.roomId))),
    terrainAreas: doc.terrainAreas.filter(a => !removed.has(a.id)) }
  for (const id of removeRooms) doc = removeRoomFromTopology(doc, id)
  return doc
}

function propShape(p: Pick<PropV2, 'positionMm' | 'rotationDeg' | 'scale' | 'sizeMm'>) {
  const scale = p.scale ?? 1
  return propFootprint(p.positionMm, p.sizeMm.width * scale, p.sizeMm.depth * scale, p.rotationDeg)
}

const angle = (frame: RoadFrame) => Math.atan2(frame.tangent.y, frame.tangent.x) * 180 / Math.PI
const world = (frame: RoadFrame, p: PointMm) => roundPoint(at(frame, p.x, p.y))
const lamp: StreetPatternPropV2 = {
  name: '街道路灯', category: 'generic', volumeKind: 'lamp', layer: 'object', positionMm: { x: 0, y: 0 },
  sizeMm: { width: 360, depth: 360, height: 2450 }, elevationMm: 0, rotationDeg: 0,
  glow: { color: '#ffc577', radiusMm: 3300, intensity: .9 }, tint: '#524533',
}
function frontDoor(polygon: PointMm[], y: number) {
  let best = -1, edgeIndex = 0
  for (const [i, a] of polygon.entries()) {
    const b = polygon[(i + 1) % polygon.length]
    const score = Math.abs(b.x - a.x) / Math.max(100, Math.abs(y + (a.y + b.y) / 2))
    if (score > best) { best = score; edgeIndex = i }
  }
  const a = polygon[edgeIndex], b = polygon[(edgeIndex + 1) % polygon.length]
  const length = Math.hypot(a.x - b.x, a.y - b.y)
  if (length < 1300) return []
  return [{ edgeIndex, kind: 'door' as const, widthMm: 1000, heightMm: 2000, sillMm: 0,
    centerOffsetMm: Math.round(length / 2), state: 'closed' as const, locked: false }]
}

function placeHome(
  doc: WorldDocumentV2, area: TerrainAreaV2, house: StreetPatternHouseV2, frame: RoadFrame, slot: string,
  seed: number, reserved: ReadonlySet<Id>, allocate: Allocate, packId: string,
) {
  const polygonMm = house.polygonMm.map(p => world(frame, p))
  const rng = createSeededRng(stableHash(slot) ^ seed)
  const roof = { ...house.roof }
  if (roof.chimneyPositionMm) roof.chimneyPositionMm = world(frame, roof.chimneyPositionMm)
  if (Math.abs(frame.tangent.y) > Math.abs(frame.tangent.x) && roof.ridgeAxis !== 'auto') {
    roof.ridgeAxis = roof.ridgeAxis === 'x' ? 'y' : 'x'
  }
  const vary = house.vary && house.rule !== 'unique'
  if (vary && roof.style !== 'none' && roof.style !== 'flat') {
    roof.material = rng.pick([roof.material, 'terracotta', 'wood-shingle', 'slate'] as const)
  }
  const facade = vary ? { seed: rng.int(0, 0xffffffff), weathering: rng.int(15, 78) / 100 } : house.facade
  const frontage = house.frontage && vary ? { ...house.frontage, roofTone: rng.pick(['clay', 'ochre', 'slate', 'sage'] as const) }
    : house.frontage
  const { wallHeightMm, wallStyle, wallThicknessMm, name, purpose, floorMaterial, floorTextureAssetId } = house
  const openings = house.openings.length ? house.openings : frontDoor(house.polygonMm, house.positionMm.y)
  const { floorId, elevationMm, layerId, visibility } = area
  const entityPackId = house.packId ?? (packId === doc.packId ? undefined : packId)
  const placed = insertBuildingStamp(doc, { room: { name, purpose, polygonMm, floorId, layerId, visibility, elevationMm,
    wallHeightMm, wallStyle, wallThicknessMm, floorMaterial, floorTextureAssetId,
    ...(entityPackId ? { packId: entityPackId } : {}) }, roof, facade, frontage, openings }, reserved, new Set())
  if (!placed) return
  const { roomId } = placed
  for (const wall of placed.doc.walls) if (wall.roomIds.includes(roomId)) {
    const index = polygonMm.findIndex(p => p.x === wall.startMm.x && p.y === wall.startMm.y)
    const items = openings.filter(o => o.edgeIndex === index)
    wall.openings.forEach((o, i) => {
      const exterior = o.kind === 'door' && purpose === 'district-exterior'
      o.locked = exterior || items[i].locked
      o.state = exterior ? 'closed' : items[i].state
    })
  }
  const furniture = house.furniture.map(p => ({ ...p, id: allocate('prop'), floorId, layerId, visibility, roomId,
    positionMm: world(frame, p.positionMm), rotationDeg: p.rotationDeg + angle(frame), elevationMm: elevationMm + p.elevationMm }))
  if (furniture.some(p => !pointInPolygonMm(p.positionMm, polygonMm))) return
  placed.doc.props = [...placed.doc.props, ...furniture]
  return placed
}

export function growPattern(
  doc: WorldDocumentV2, district: DistrictV2, road: PathV2, area: TerrainAreaV2, fits: Accept, origin: number,
  reserved: ReadonlySet<Id>, allocate: Allocate, buildingsPackId: string, propsPackId: string, surfacesPackId: string,
) {
  const pattern = district.pattern!
  const deck = measurePathDeckMm(road)
  if (!deck) throw new Error('道路长度不足。')
  const pitch = pattern.lengthMm
  const start = Math.floor(-origin / pitch), end = Math.floor((deck.lengthMm - origin) / pitch)
  const count = end - start + 1
  const spacing = pattern.lampSpacingMm
  if (count > 512 || count * pattern.houses.length > 512 ||
    (spacing && deck.lengthMm / spacing > 2048) || count * (pattern.scenery.length +
      pattern.houses.reduce((n, h) => n + h.furniture.length, 0)) > 10000) throw new Error('街段过长或样板过密，请分区应用。')
  const used = new Map(district.members.map(m => [m.slot, m.entityId]))
  const { layerId, floorId, visibility, elevationMm } = area
  const obstacles = collectFillBlockers(doc, floorId, 4000)
  if (!obstacles) throw new Error('这片地区的障碍物过多，请分区编辑。')
  const yardIds = new Set([...doc.districts ?? [], district].flatMap(d => d.members.filter(m => m.kind === 'yard').map(m => m.entityId)))
  for (const ground of doc.terrainAreas) if (ground.floorId === floorId && yardIds.has(ground.id)) {
    obstacles.add(streetFootprint(ground.polygonMm))
  }
  const register = (slot: string, kind: DistrictMemberV2['kind'], entityId: string) => {
    district.members.push({ slot, entityId, kind })
    used.set(slot, entityId)
  }
  const acceptsSide = (y: number) => district.side === 'both' || (y < 0) === (district.side === 'left')
  const toFrame = (along: number, y: number) => {
    if (along < 0 || along > deck.lengthMm || !acceptsSide(y)) return
    const frame = roadFrame(deck, along, 'right')
    if (!frame) return
    const offset = y + Math.sign(y) * (road.widthMm - pattern.roadWidthMm) / 2
    return { ...frame, origin: at(frame, 0, offset) }
  }
  const yards: { slot: string; frame: RoadFrame; house: StreetPatternHouseV2 }[] = []
  for (let k = start; k <= end; k++) for (const [i, lot] of pattern.houses.entries()) {
    // A landmark owns its original lot. Later blocks can use a neighbouring house on the same side.
    const pos = lot.positionMm
    const house = lot.rule === 'unique' && k !== 0 ? pattern.houses.find(h =>
      h.rule === 'repeat' && Math.sign(h.positionMm.y) === Math.sign(pos.y)) : lot
    if (!house) continue
    const frame = toFrame(origin + k * pitch + pos.x, pos.y)
    if (!frame) continue
    const slot = keyFor(pattern, 'house', i, k)
    const shape = streetFootprint(house.polygonMm.map(p => world(frame, p)))
    if (!used.has(slot)) {
      const clearance = Math.max(120, house.roof.overhangMm + 80)
      if (!fits(shape, clearance) || obstacles.blocks(shape, clearance)) continue
      const placed = placeHome(doc, area, house, frame, slot, district.seed, reserved, allocate, buildingsPackId)
      if (!placed) continue
      doc = placed.doc
      obstacles.add(shape, clearance)
      register(slot, 'room', placed.roomId)
    }
    if (house.yardDepthMm && used.get(slot)) yards.push({ slot: keyFor(pattern, 'yard', i, k), frame, house })
  }
  // A courtyard is editable ground behind its house. Keep it clear of the street, water and other buildings.
  // Existing garden furniture and flower beds can stand on it, including those in the original street.
  const yardBlockers = collectFillBlockers({ ...doc, props: [] }, floorId, 4000)
  if (!yardBlockers) throw new Error('地区内容过多。')
  for (const ground of doc.terrainAreas) if (ground.floorId === floorId && yardIds.has(ground.id)) {
    yardBlockers.add(streetFootprint(ground.polygonMm))
  }
  for (const { slot, frame, house } of yards) {
    if (used.has(slot)) continue
    const sign = Math.sign(house.positionMm.y)
    const { minX, maxX, minY, maxY } = streetFootprint(house.polygonMm).bounds
    const near = (sign > 0 ? maxY : minY) + sign * Math.max(500, 2 * house.roof.overhangMm + 120)
    const far = near + sign * house.yardDepthMm
    const polygonMm = [[minX, near], [maxX, near], [maxX, far], [minX, far]].map(([x, y]) => world(frame, { x, y }))
    const shape = streetFootprint(polygonMm)
    if (!fits(shape) || yardBlockers.blocks(shape, 60)) continue
    const id = allocate('terrain')
    doc = { ...doc, terrainAreas: [...doc.terrainAreas, { id, kind: 'ground', polygonMm, floorId, layerId,
      elevationMm, priority: area.priority + 1, material: 'ground-gravel', visibility,
      ...(surfacesPackId === doc.packId ? {} : { packId: surfacesPackId }) }] }
    register(slot, 'yard', id)
    yardBlockers.add(shape)
  }
  const props: PropV2[] = []
  const blockers = collectFillBlockers(doc, floorId, 4000)
  if (!blockers) throw new Error('地区内容过多。')
  const add = (slot: string, frame: RoadFrame, item: StreetPatternPropV2) => {
    const prop = { ...item, ...(item.packId === undefined && propsPackId !== doc.packId ? { packId: propsPackId } : {}),
      positionMm: roundPoint(frame.origin), rotationDeg: item.rotationDeg + angle(frame),
      elevationMm: elevationMm + item.elevationMm, layerId, floorId, visibility }
    const shape = propShape(prop)
    if (!fits(shape) || blockers.blocks(shape, 100)) return false
    const id = allocate('prop')
    props.push({ ...prop, id })
    register(slot, 'prop', id)
    blockers.add(shape, 160)
    return true
  }
  if (spacing) for (let i = Math.floor(-origin / spacing); i <= Math.floor((deck.lengthMm - origin) / spacing); i++) {
    const slot = keyFor(pattern, 'lamp', 0, i)
    if (used.has(slot)) continue
    const distance = origin + (i + .5) * spacing
    for (const side of [1, -1]) {
      const frame = toFrame(distance, side * (pattern.roadWidthMm / 2 + 560))
      if (frame && add(slot, frame, lamp)) break
    }
  }
  for (let k = start; k <= end; k++) for (const [i, { prop, rule }] of pattern.scenery.entries()) {
    if (rule === 'unique' && k !== 0) continue
    const slot = keyFor(pattern, 'prop', i, k)
    if (used.has(slot)) continue
    const rng = createSeededRng(stableHash(slot) ^ district.seed)
    const pos = prop.positionMm
    for (let step = 0; step < (rule === 'scatter' ? 8 : 1); step++) {
      const dx = rule === 'scatter' ? rng.int(-1800, 1800) : 0, dy = rule === 'scatter' ? rng.int(-1100, 1100) : 0
      const frame = toFrame(origin + k * pitch + pos.x + dx, pos.y + dy)
      if (frame && add(slot, frame, prop)) break
    }
  }
  return { ...doc, props: [...doc.props, ...props] }
}
