import {
  addQuarterTurns, assemblyContentBoundsMm, assemblyPointTransform, assertAssemblyFits, boundsCenterMm, boundsCornersMm,
  boundsOfPointsMm, hasNonFlatHeightfield, isMapGround, type AssemblyContent, type QuarterTurns,
} from './assembly-geometry.js'
import { assemblySceneryKeepIssue, collectUnmodifiedSceneryBindings, createSceneryBaseline, rebaseSceneryBindings, reconcileAssemblyScenery, remapSceneryBaseline, type AssemblySceneryMode } from './assembly-scenery.js'
import { filterWorldForAudience, pointInPolygonMm, pointInResolvedMask } from './audience.js'
import { mapBuildingOverridePositions, type BuildingRoomOverridesV2 } from './building-attributes.js'
import { expandedBoundsMm } from './floor-bounds.js'
import { transformFluidSettingsMm } from './fluid.js'
import { getMapTokenAssetIds, getTokenFootprintMm } from './map-token.js'
import { getPackPropLabel, isPackDefaultPropName } from './pack-labels.js'
import { sameJsonValue } from './safe-json.js'
import { getTacticalGrid } from './tactical-grid.js'
import { createWorldIdAllocator, wallLengthMm, worldEntityIds } from './topology.js'
import type { AssemblyV2, Audience, BoundsMm, EmbeddedAssetV2, FloorV2, Id, PointMm, PropV2, UserLayerV2, Visibility, WorldDocumentV2 } from './world.js'

export interface AssemblyPlacementV2 {
  floorId: Id
  anchorMm: PointMm
  quarterTurns: QuarterTurns
}

export interface AssemblyImportV2 extends AssemblyPlacementV2 {
  sourceFloorId: Id
  sourceUpdatedAt?: number
  includeBaseGround?: boolean
}

export interface AssemblyUpdateOptions {
  preserveTheme?: boolean
}

export type AssemblyReferenceV2 = { floorId: Id; visibility?: Visibility } & ({ openingId: Id } | { pointMm: PointMm })

const contentKeys = ['buildings', 'rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'privacyMasks', 'notes'] as const

function assemblyName(name: string): string {
  return name.trim().slice(0, 100) || '建筑'
}

function findAssembly(doc: WorldDocumentV2, id: Id): AssemblyV2 {
  const group = doc.assemblies?.find(candidate => candidate.id === id)
  if (!group) throw new Error('所选建筑已移除。')
  return group
}

function requireFloor(doc: WorldDocumentV2, id: Id): FloorV2 {
  const floor = doc.floors.find(candidate => candidate.id === id)
  if (!floor) throw new Error('所选楼层已移除。')
  return floor
}

function assemblyTree(doc: WorldDocumentV2, root: AssemblyV2) {
  const children = new Map<Id, AssemblyV2[]>()
  for (const group of doc.assemblies ?? []) {
    if (!group.parentId) continue
    const siblings = children.get(group.parentId) ?? []
    siblings.push(group)
    children.set(group.parentId, siblings)
  }
  const subtree = new Map([[root.id, root]])
  for (const group of subtree.values()) {
    for (const child of children.get(group.id) ?? []) subtree.set(child.id, child)
  }
  return subtree
}

function assemblyMembers(doc: WorldDocumentV2, root: AssemblyV2, strict = false) {
  const groups = assemblyTree(doc, root)
  const layers = (doc.layers ?? []).filter(layer => layer.assemblyId !== undefined && groups.has(layer.assemblyId))
  const layerIds = new Set(layers.map(layer => layer.id))
  const owns = (entity: { layerId?: Id }) => entity.layerId !== undefined && layerIds.has(entity.layerId)
  const rooms = doc.rooms.filter(owns)
  const roomIds = new Set(rooms.map(room => room.id))
  const walls = doc.walls.filter(wall => owns(wall) || wall.roomIds.some(id => roomIds.has(id)))
  const wallIds = new Set(walls.map(wall => wall.id))
  const buildingIds = new Set([...rooms, ...walls].flatMap(entity => entity.buildingId ?? []))
  const buildings = doc.buildings.filter(building => buildingIds.has(building.id) || building.roomIds.some(id => roomIds.has(id)))
  const ownedBuildings = new Set(buildings.map(building => building.id))
  if (strict) {
    const crossesRoom = (entity: { layerId?: Id; roomId?: Id }) => entity.roomId !== undefined && owns(entity) !== roomIds.has(entity.roomId)
    const shared = walls.some(wall => (wall.layerId !== undefined && !owns(wall)) || wall.roomIds.some(id => !roomIds.has(id)))
      || buildings.some(building => building.roomIds.some(id => !roomIds.has(id)))
      || doc.rooms.some(room => !owns(room) && room.buildingId !== undefined && ownedBuildings.has(room.buildingId))
      || doc.walls.some(wall => !wallIds.has(wall.id) && wall.buildingId !== undefined && ownedBuildings.has(wall.buildingId))
    if (shared || doc.props.some(crossesRoom) || doc.lights.some(crossesRoom)) {
      throw new Error('建筑与组外房间共用墙体或房间关联。请在同组内编辑共墙，或先解除组外关联。')
    }
  }
  const content: AssemblyContent = {
    rooms, walls, buildings, terrainAreas: doc.terrainAreas.filter(owns), paths: doc.paths.filter(owns),
    props: doc.props.filter(owns), lights: doc.lights.filter(owns), privacyMasks: doc.privacyMasks.filter(owns), notes: doc.notes.filter(owns),
  }
  const floorIds = new Set([...groups.values()].map(group => group.floorId))
  for (const key of contentKeys) for (const entity of content[key]) floorIds.add(entity.floorId)
  return { groups, layers, content, floorIds }
}

export function getAssemblyFloors(doc: WorldDocumentV2, id: Id): FloorV2[] {
  const { floorIds } = assemblyMembers(doc, findAssembly(doc, id))
  return doc.floors.filter(floor => floorIds.has(floor.id)).sort((a, b) => a.elevationMm - b.elevationMm)
}

export function getAssemblyFocus(doc: WorldDocumentV2, id: Id, floorId?: Id) {
  const group = findAssembly(doc, id)
  const { floorIds, content } = assemblyMembers(doc, group)
  const floor = requireFloor(doc, floorId && floorIds.has(floorId) ? floorId : group.floorId)
  const boundsMm = assemblyContentBoundsMm(content, floor.id, doc.grid) ?? { ...group.anchorMm, width: 1_000, height: 1_000 }
  return { assemblyId: group.id, layerId: group.editLayerId, floorId: floor.id, boundsMm }
}

function sourceSpatialContent(doc: WorldDocumentV2, includeBaseGround: boolean) {
  const floors = new Map(doc.floors.map(floor => [floor.id, floor]))
  const terrainAreas = doc.terrainAreas.filter(area => {
    const floor = floors.get(area.floorId)
    return includeBaseGround || !floor || !isMapGround(area, floor)
  })
  // A map made entirely of a ground surface still has usable spatial content.
  if (!terrainAreas.length && !doc.rooms.length && !doc.walls.length && !doc.paths.length && !doc.props.length
    && !doc.notes.length && !doc.lights.length && !doc.privacyMasks.length) return doc
  return terrainAreas.length === doc.terrainAreas.length ? doc : { ...doc, terrainAreas }
}

export function getAssemblySourceAnchor(doc: WorldDocumentV2, sourceFloorId: Id, includeBaseGround = false): PointMm {
  const floor = requireFloor(doc, sourceFloorId)
  const structuralPoints = [
    ...doc.rooms.filter(room => room.floorId === floor.id).flatMap(room => room.polygonMm),
    ...doc.walls.filter(wall => wall.floorId === floor.id).flatMap(wall => [wall.startMm, wall.endMm]),
  ]
  const bounds = boundsOfPointsMm(structuralPoints)
    ?? assemblyContentBoundsMm(sourceSpatialContent(doc, includeBaseGround), floor.id, doc.grid) ?? floor.boundsMm
  return boundsCenterMm(bounds)
}

function usedAssets(content: AssemblyContent): Set<Id> {
  const assets = new Set<Id>()
  const add = (assetId?: Id) => { if (assetId !== undefined) assets.add(assetId) }
  for (const room of content.rooms) add(room.floorTextureAssetId)
  for (const area of content.terrainAreas) add(area.textureAssetId)
  for (const prop of content.props) {
    add(prop.textureAssetId)
    add(prop.sideTextureAssetId)
    add(prop.modelAssetId)
    if (prop.token) for (const assetId of getMapTokenAssetIds(prop.token)) add(assetId)
  }
  return assets
}

function getAsset(doc: WorldDocumentV2, id: Id): EmbeddedAssetV2 {
  const asset = Object.hasOwn(doc.assets, id) && doc.assets[id]
  if (!asset || asset.id !== id || !asset.dataUrl?.startsWith(`data:${asset.mimeType};base64,`)) {
    throw new Error('建筑引用的贴图或模型缺少内嵌文件。请检查来源地图后重试。')
  }
  return asset
}

function remapMedia(source: WorldDocumentV2, target: WorldDocumentV2, allocate: (kind: string) => Id) {
  const byData = new Map<string, Id>()
  for (const [id, asset] of Object.entries(target.assets)) {
    // Public placements should never inherit a descriptive ID from an unrelated private media record.
    const opaqueId = /^(?:asset-\d+|miniature-(?:model|image)-[0-9a-f]{64})$/.test(id)
    if (id === asset.id && opaqueId && asset.dataUrl) byData.set(asset.dataUrl, id)
  }
  const assets = { ...target.assets }
  const ids = new Map<Id, Id>()
  for (const oldId of usedAssets(source)) {
    const asset = getAsset(source, oldId)
    let id = byData.get(asset.dataUrl!)
    if (id === undefined) {
      id = allocate('asset')
      assets[id] = { ...asset, id }
      byData.set(asset.dataUrl!, id)
    }
    ids.set(oldId, id)
  }
  return { assets, asset: (id: Id | undefined) => id === undefined ? undefined : ids.get(id)! }
}

function mappedFloors(source: WorldDocumentV2, target: WorldDocumentV2, from: FloorV2, to: FloorV2, anchor: PointMm, allocate: (kind: string) => Id) {
  const elevationOffset = to.elevationMm - from.elevationMm
  const floors = [...target.floors]
  const fresh = new Set<Id>()
  const floorsById = new Map<Id, Id>([[from.id, to.id]])
  const used = new Set<Id>([to.id])
  for (const floor of source.floors) {
    if (floor === from) continue
    const elevationMm = floor.elevationMm + elevationOffset
    if (!Number.isSafeInteger(elevationMm)) throw new Error('建筑楼层高程超出支持的范围。')
    const matches = floors.filter(existing => existing.elevationMm === elevationMm)
    if (matches.length > 1 || (matches[0] && used.has(matches[0].id))) {
      throw new Error('来源或目标存在同一高程的多个楼层，无法自动对齐。')
    }
    const id = matches[0]?.id ?? allocate('floor')
    if (!matches.length) {
      floors.push({ id, name: '', index: 0, elevationMm, boundsMm: { ...anchor, width: 1, height: 1 } })
      fresh.add(id)
    }
    used.add(id)
    floorsById.set(floor.id, id)
  }
  if (!fresh.size) return { floors, floorsById, elevationOffset }
  const ordered = floors.toSorted((a, b) => a.elevationMm - b.elevationMm || a.index - b.index)
  const baseIndex = ordered.indexOf(to) - to.index
  const indices = new Map(ordered.map((floor, index) => [floor.id, index - baseIndex]))
  return {
    floors: floors.map(floor => {
      const index = indices.get(floor.id)!
      const name = fresh.has(floor.id) ? index < 0 ? `B${-index}` : `${index + 1}F` : floor.name
      return { ...floor, index, name }
    }),
    floorsById, elevationOffset,
  }
}

function numberMm(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error('建筑尺寸或坐标超出支持的范围。')
  return value
}

function transformContent(content: AssemblyContent, point: (value: PointMm) => PointMm, turns: QuarterTurns, elevationOffset = 0): AssemblyContent {
  const position = <T extends { positionMm: PointMm }>(entity: T): T => ({ ...entity, positionMm: point(entity.positionMm) })
  const polygon = <T extends { polygonMm: PointMm[] }>(entity: T): T => ({ ...entity, polygonMm: entity.polygonMm.map(point) })
  const height = <T extends { elevationMm: number }>(entity: T): T => ({ ...entity, elevationMm: numberMm(entity.elevationMm + elevationOffset) })
  const direction = assemblyPointTransform({ x: 0, y: 0 }, { x: 0, y: 0 }, turns)
  const rotateRoof = (original: WorldDocumentV2['buildings'][number]['roof']) => {
    const roof = { ...original }
    if (roof.chimneyPositionMm) roof.chimneyPositionMm = point(roof.chimneyPositionMm)
    if (turns % 2 && roof.ridgeAxis !== 'auto') roof.ridgeAxis = roof.ridgeAxis === 'x' ? 'y' : 'x'
    return roof
  }
  return {
    buildings: content.buildings.map(building => ({ ...building, roof: rotateRoof(building.roof),
      ...(building.profile && { profile: mapBuildingOverridePositions(building.profile, point) }) })),
    rooms: content.rooms.map(room => {
      const moved = height(polygon(room))
      if (room.frontage) moved.frontage = { ...room.frontage, roof: rotateRoof(room.frontage.roof) }
      if (room.tower) moved.tower = { ...room.tower, centerMm: point(room.tower.centerMm),
        ...(turns && { phaseDeg: ((room.tower.phaseDeg ?? 0) + turns * 90) % 360 }) }
      return moved
    }),
    walls: content.walls.map(wall => height({ ...wall, startMm: point(wall.startMm), endMm: point(wall.endMm) })),
    terrainAreas: content.terrainAreas.map(area => height({ ...polygon(area),
      ...(area.furrowAngleDeg !== undefined && turns && { furrowAngleDeg: (area.furrowAngleDeg % 180 + turns * 90 + 180) % 180 }),
      fluid: transformFluidSettingsMm(area.fluid, point, direction, elevationOffset),
    })),
    paths: content.paths.map(path => height({ ...path, centerlineMm: path.centerlineMm.map(point),
      fromElevationMm: path.fromElevationMm === undefined ? undefined : numberMm(path.fromElevationMm + elevationOffset),
      toElevationMm: path.toElevationMm === undefined ? undefined : numberMm(path.toElevationMm + elevationOffset) })),
    props: content.props.map(prop => height({ ...position(prop),
      ...(prop.mountSource && { mountSource: { ...prop.mountSource, offsetMm: direction(prop.mountSource.offsetMm) } }),
      rotationDeg: turns ? ((prop.rotationDeg % 360 + turns * 90 + 360) % 360) : prop.rotationDeg })),
    lights: content.lights.map(light => height(position(light))),
    privacyMasks: content.privacyMasks.map(polygon),
    notes: content.notes.map(position),
  }
}

function mergeContent<T extends AssemblyContent>(doc: T, content: AssemblyContent): T {
  return {
    ...doc, buildings: [...doc.buildings, ...content.buildings], rooms: [...doc.rooms, ...content.rooms], walls: [...doc.walls, ...content.walls],
    terrainAreas: [...doc.terrainAreas, ...content.terrainAreas], paths: [...doc.paths, ...content.paths], props: [...doc.props, ...content.props],
    lights: [...doc.lights, ...content.lights], privacyMasks: [...doc.privacyMasks, ...content.privacyMasks], notes: [...doc.notes, ...content.notes],
  }
}

function replaceContent<T extends AssemblyContent>(doc: T, previous: AssemblyContent, next?: AssemblyContent): T {
  const replace = <Entity extends { id: Id }>(oldEntities: Entity[], before: Entity[], after?: Entity[]): Entity[] => {
    if (!before.length) return oldEntities
    const selected = new Set(before.map(entity => entity.id))
    const changed = new Map(after?.map(entity => [entity.id, entity]))
    return oldEntities.flatMap(entity => selected.has(entity.id) ? changed.get(entity.id) ?? [] : entity)
  }
  return {
    ...doc, buildings: replace(doc.buildings, previous.buildings, next?.buildings), rooms: replace(doc.rooms, previous.rooms, next?.rooms),
    walls: replace(doc.walls, previous.walls, next?.walls), terrainAreas: replace(doc.terrainAreas, previous.terrainAreas, next?.terrainAreas),
    paths: replace(doc.paths, previous.paths, next?.paths), props: replace(doc.props, previous.props, next?.props),
    lights: replace(doc.lights, previous.lights, next?.lights), privacyMasks: replace(doc.privacyMasks, previous.privacyMasks, next?.privacyMasks),
    notes: replace(doc.notes, previous.notes, next?.notes),
  }
}

function publicContentBounds(doc: WorldDocumentV2, content: AssemblyContent, floorId: Id) {
  const view = filterWorldForAudience({ ...doc, ...content, extensions: undefined }, 'player', floorId)
  return assemblyContentBoundsMm({ ...view, privacyMasks: [] }, floorId, doc.grid)
}

function expandPlacedFloors(doc: WorldDocumentV2, content: AssemblyContent): WorldDocumentV2 {
  const floors = doc.floors.map(floor => {
    const bounds = publicContentBounds(doc, content, floor.id)
    if (!bounds) return floor
    const boundsMm = expandedBoundsMm(floor.boundsMm, boundsCornersMm(bounds))
    boundsCornersMm(boundsMm).forEach(({ x, y }) => { numberMm(x); numberMm(y) })
    numberMm(boundsMm.width)
    numberMm(boundsMm.height)
    return boundsMm === floor.boundsMm ? floor : { ...floor, boundsMm }
  })
  return { ...doc, floors }
}

function checkPlacement(input: AssemblyPlacementV2) {
  if (![0, 1, 2, 3].includes(input.quarterTurns)) throw new Error('只能按 90° 的倍数旋转建筑。')
  numberMm(input.anchorMm.x)
  numberMm(input.anchorMm.y)
}

/** The legacy key joins sorted IDs with '+', which can also occur within an ID. */
function remapJoinedRelationIds(body: string, lookup: (id: Id) => Id | undefined): string | undefined {
  const memo = new Map<string, Id[] | null | undefined>()
  const ends = Array.from({ length: body.length }, (_, index) => index).filter(index => body[index] === '+')
  ends.push(body.length)
  // A null result means that more than one interpretation fits the source map.
  function visit(offset: number, previous: Id): Id[] | null | undefined {
    // Offset and the preceding ID's length uniquely identify that substring.
    const state = `${offset}:${previous.length}`
    if (memo.has(state)) return memo.get(state)
    let result: Id[] | null | undefined
    for (const end of ends) {
      if (end <= offset) continue
      const oldId = body.slice(offset, end)
      if (oldId <= previous) continue
      const id = lookup(oldId)
      if (!id) continue
      const rest = end === body.length ? [] : visit(end + 1, oldId)
      if (rest === undefined) continue
      if (rest === null || result) {
        result = null
        break
      }
      result = [id, ...rest]
    }
    memo.set(state, result)
    return result
  }
  return visit(0, '')?.sort().join('+')
}

function copyPlacement(
  target: WorldDocumentV2, source: WorldDocumentV2, input: AssemblyPlacementV2, sourceFloorId: Id, sourceAnchor: PointMm,
  options: { source?: AssemblyV2['source']; parentId?: Id; duplicateFrom?: AssemblyV2; replace?: AssemblyV2 }, reservedIds?: ReadonlySet<Id>,
) {
  checkPlacement(input)
  const from = requireFloor(source, sourceFloorId)
  const to = requireFloor(target, input.floorId)
  const allocate = createWorldIdAllocator(target, reservedIds)
  const replacing = options.replace
  const assembly: AssemblyV2 = {
    id: replacing?.id ?? allocate('assembly'), name: replacing?.name ?? assemblyName(source.name), floorId: to.id, anchorMm: input.anchorMm,
    quarterTurns: input.quarterTurns, editLayerId: replacing?.editLayerId ?? allocate('layer'), parentId: options.parentId, source: options.source,
  }
  const turns = addQuarterTurns(input.quarterTurns, -(options.duplicateFrom?.quarterTurns ?? 0))
  const point = assemblyPointTransform(sourceAnchor, input.anchorMm, turns)
  const { floors, floorsById, elevationOffset } = mappedFloors(source, target, from, to, input.anchorMm, allocate)
  if (!contentKeys.some(key => source[key].length)) throw new Error('来源没有可放置的地图内容。')

  const layerIds = new Map((source.layers ?? []).map(layer => [layer.id, allocate('layer')]))
  const groupIds = new Map((source.assemblies ?? []).map(group => [group.id, allocate('assembly')]))
  const sceneryIds = { props: new Map(source.props.map(prop => [prop.id, allocate('prop')])),
    notes: new Map(source.notes.map(note => [note.id, allocate('note')])) }
  const sourceGrid = getTacticalGrid(source)
  const fixFootprint = sourceGrid.sizeMm !== getTacticalGrid(target).sizeMm
  const layers = [...target.layers ?? []]
  const lastOrder = layers.reduce((max, layer) => Math.max(max, layer.order), -1)
  const nextOrder = (offset: number) => Math.min(Number.MAX_SAFE_INTEGER, lastOrder + offset)
  if (!replacing) layers.push({ id: assembly.editLayerId, assemblyId: assembly.id, name: assembly.name.slice(0, 80), visible: true, locked: false, order: nextOrder(1) })
  for (const [index, layer] of (source.layers ?? []).toSorted((a, b) => a.order - b.order).entries()) {
    layers.push({ ...layer, id: layerIds.get(layer.id)!, assemblyId: groupIds.get(layer.assemblyId ?? '') ?? assembly.id, order: nextOrder(index + 2) })
  }
  const groups = (source.assemblies ?? []).map(group => ({
    ...group, id: groupIds.get(group.id)!, parentId: groupIds.get(group.parentId ?? '') ?? assembly.id, floorId: floorsById.get(group.floorId)!,
    editLayerId: layerIds.get(group.editLayerId)!, anchorMm: point(group.anchorMm), quarterTurns: addQuarterTurns(group.quarterTurns, turns),
    scenery: remapSceneryBaseline(group.scenery, sceneryIds, id => layerIds.get(id), fixFootprint),
  }))

  const roomsById = new Map(source.rooms.map(room => [room.id, allocate('room')]))
  // Allocate every structural source ID before copying relations. Relation pins
  // carry source IDs in their keys, so allocating lazily would leave ancestry
  // pointing back at the source map (or at an unrelated same-named target ID).
  const wallsById = new Map(source.walls.map(wall => [wall.id, allocate('wall')]))
  const terrainById = new Map(source.terrainAreas.map(area => [area.id, allocate('terrain')]))
  const pathsById = new Map(source.paths.map(path => [path.id, allocate('path')]))
  const relationIds = new Map<Id, Id>()
  function relationId(id: Id): Id {
    const mapped = relationIds.get(id) ?? allocate('relation-group')
    relationIds.set(id, mapped)
    return mapped
  }
  const buildingsById = new Map(source.buildings.map(building => [building.id, allocate('building')]))
  const openingsById = new Map(source.walls.flatMap(wall => wall.openings.map(opening => [opening.id, allocate('opening')])))
  const waterFloors = new Map(source.terrainAreas.filter(area => area.kind === 'water').map(area => [area.id, area.floorId]))
  const roadFloors = new Map(source.paths.filter(path => path.kind === 'road').map(path => [path.id, path.floorId]))
  const roomFloors = new Map(source.rooms.map(room => [room.id, room.floorId]))
  function mapRelationKey(key: string, kind: 'wall' | 'path' | 'room', ownerId: Id, floorId: Id): string | undefined {
    const family = /^(bridge|arch|stairs|room-door|fusion-door|fusion):/.exec(key)?.[1]
    if (family === undefined) return key
    if (key.length > 160) return undefined
    if (family === 'room-door') {
      const room = kind === 'room' ? roomsById.get(ownerId) : undefined
      return room && key === `room-door:${ownerId}` ? `room-door:${room}` : undefined
    }
    if (family === 'fusion-door' || family === 'fusion') {
      if (kind === 'path') return undefined
      const rooms = remapJoinedRelationIds(key.slice(family.length + 1), id => roomFloors.get(id) === floorId ? roomsById.get(id) : undefined)
      const result = rooms && `${family}:${rooms}`
      return result && result.length <= 160 ? result : undefined
    }
    const isArch = family === 'arch'
    if (kind !== (isArch ? 'wall' : 'path')) return undefined
    const prefix = `${family}:${ownerId}:`
    const newOwner = isArch ? wallsById.get(ownerId) : pathsById.get(ownerId)
    if (!newOwner || !key.startsWith(prefix)) return undefined
    const tail = key.slice(prefix.length)
    if (family === 'stairs') return /^\d+$/.test(tail) ? `stairs:${newOwner}:${tail}` : undefined
    const suffixStart = tail.lastIndexOf(':')
    const index = tail.slice(suffixStart + 1)
    if (suffixStart < 1 || !/^\d+$/.test(index)) return undefined
    const floors = isArch ? roadFloors : waterFloors
    const ids = isArch ? pathsById : terrainById
    const remapped = remapJoinedRelationIds(tail.slice(0, suffixStart), id => floors.get(id) === floorId ? ids.get(id) : undefined)
    if (!remapped) return undefined
    const result = `${family}:${newOwner}:${remapped}:${index}`
    return result.length <= 160 ? result : undefined
  }
  const unique = (ids: ReadonlyMap<Id, Id>, id?: Id): Id | undefined => {
    if (id === undefined) return undefined
    const mapped = ids.get(id)
    if (mapped === undefined) throw new Error('来源建筑存在断开的房间、楼层或墙体引用。')
    return mapped
  }
  if (roomsById.size !== source.rooms.length || buildingsById.size !== source.buildings.length || floorsById.size !== source.floors.length
    || sceneryIds.props.size !== source.props.length || sceneryIds.notes.size !== source.notes.length) {
    throw new Error('来源包含重复的房间、建筑、楼层或布景标识。')
  }
  const { asset, assets } = remapMedia(source, target, allocate)
  const layerOnFloor = (value: { layerId?: Id; floorId: Id }) => ({
    floorId: unique(floorsById, value.floorId)!,
    layerId: value.layerId === undefined ? assembly.editLayerId : unique(layerIds, value.layerId),
  })
  const identity = (value: { layerId?: Id; floorId: Id }, kind: string) => ({ id: allocate(kind), ...layerOnFloor(value) })
  function copyProp(prop: PropV2): PropV2 {
    const token = prop.token && { ...prop.token }
    if (token?.footprint.mode === 'cells' && fixFootprint) {
      const { width, depth } = getTokenFootprintMm(token, sourceGrid)
      token.footprint = { mode: 'physical', widthMm: numberMm(width), depthMm: numberMm(depth) }
    }
    if (token?.appearance) token.appearance = {
      ...token.appearance, poses: token.appearance.poses.map(pose => ({ ...pose, modelAssetId: asset(pose.modelAssetId)!, textureAssetId: asset(pose.textureAssetId)! })),
    }
    return { ...prop, ...layerOnFloor(prop), id: sceneryIds.props.get(prop.id)!, roomId: unique(roomsById, prop.roomId), textureAssetId: asset(prop.textureAssetId),
      ...(prop.bakedJoinGroup && { bakedJoinGroup: relationId(prop.bakedJoinGroup) }),
      sideTextureAssetId: asset(prop.sideTextureAssetId), modelAssetId: asset(prop.modelAssetId), token, extras: undefined }
  }
  function copyOverrides<T extends BuildingRoomOverridesV2>(value: T): T {
    if (!value.attachmentOverrides) return value
    const attachmentOverrides = value.attachmentOverrides.map(item => {
      const slot = /^(auto:(?:door-lantern:\d+:|flowerbox:\d+:window-))(.+)$/.exec(item.id)
      const openingId = slot && openingsById.get(slot[2])
      return slot && openingId ? { ...item, id: slot[1] + openingId } : item
    })
    return { ...value, attachmentOverrides }
  }
  const mapped: AssemblyContent = {
    buildings: source.buildings.map(building => ({ ...building, id: buildingsById.get(building.id)!, floorId: unique(floorsById, building.floorId)!,
      roomIds: building.roomIds.map(id => unique(roomsById, id)!),
      ...(building.profile && { profile: { ...copyOverrides(building.profile),
        ...(building.profile.roomOverrides && { roomOverrides: Object.fromEntries(Object.entries(building.profile.roomOverrides).flatMap(([id, overrides]) => {
          const mappedRoom = roomsById.get(id)
          return mappedRoom ? [[mappedRoom, copyOverrides(overrides)]] : []
        })) }) } }) })),
    rooms: source.rooms.map(room => ({ ...room, ...layerOnFloor(room), id: roomsById.get(room.id)!,
      ...(room.address && { address: { ...room.address, streetId: unique(pathsById, room.address.streetId)! } }),
      ...(room.bakedWaterGroup && { bakedWaterGroup: relationId(room.bakedWaterGroup) }),
      buildingId: unique(buildingsById, room.buildingId), floorTextureAssetId: asset(room.floorTextureAssetId),
      ...(room.storeySection && { storeySection: { ...room.storeySection, sourceRoomId: unique(roomsById, room.storeySection.sourceRoomId) } }) })),
    walls: source.walls.map(wall => {
      const entity = { id: wallsById.get(wall.id)!, ...layerOnFloor(wall) }
      if (wall.layerId === undefined && wall.roomIds.length) entity.layerId = undefined
      const pinnedRelationKeys = (wall.pinnedRelationKeys ?? []).map(key => mapRelationKey(key, 'wall', wall.id, wall.floorId))
        .filter((key): key is string => key !== undefined)
      const mappedWall: typeof wall = { ...wall, ...entity, buildingId: unique(buildingsById, wall.buildingId), roomIds: wall.roomIds.map(id => unique(roomsById, id)!),
        openings: wall.openings.map(opening => {
          const copy = { ...opening, id: openingsById.get(opening.id)!, wallId: entity.id }
          const pin = opening.pinnedSource
          if (pin?.kind === 'room' || pin?.kind === 'wall') {
            const id = (pin.kind === 'room' ? roomsById : wallsById).get(pin.id)
            const key = mapRelationKey(pin.key, pin.kind, pin.id, wall.floorId)
            if (id && key) copy.pinnedSource = { kind: pin.kind, id, key,
              ...(pin.bakedWaterGroup && { bakedWaterGroup: relationId(pin.bakedWaterGroup) }) }
            else delete copy.pinnedSource
          }
          return copy
        }) }
      if (pinnedRelationKeys.length) mappedWall.pinnedRelationKeys = pinnedRelationKeys
      else delete mappedWall.pinnedRelationKeys
      return mappedWall
    }),
    terrainAreas: source.terrainAreas.map(area => ({ ...area, id: terrainById.get(area.id)!, ...layerOnFloor(area), textureAssetId: asset(area.textureAssetId),
      ...(area.bakedWaterGroup && { bakedWaterGroup: relationId(area.bakedWaterGroup) }) })),
    paths: source.paths.map(path => {
      const fromRoomId = path.stairConnection && roomsById.get(path.stairConnection.fromRoomId)
      const toRoomId = path.stairConnection && roomsById.get(path.stairConnection.toRoomId)
      const pinnedSource = path.pinnedSource
      const sourceOwner = pinnedSource && pinnedSource.kind === 'path' ? pathsById.get(pinnedSource.id) : undefined
      const sourceKey = pinnedSource && sourceOwner ? mapRelationKey(pinnedSource.key, 'path', pinnedSource.id, path.floorId) : undefined
      const pinnedRelationKeys = (path.pinnedRelationKeys ?? []).map(key => mapRelationKey(key, 'path', path.id, path.floorId))
        .filter((key): key is string => key !== undefined)
      const mappedPath: typeof path = { ...path, id: pathsById.get(path.id)!, ...layerOnFloor(path),
        ...(sourceOwner && sourceKey ? { pinnedSource: { kind: 'path' as const, id: sourceOwner, key: sourceKey } } : pinnedSource ? { pinnedSource: undefined } : {}),
        stairConnection: fromRoomId && toRoomId ? { fromRoomId, toRoomId } : undefined }
      if (pinnedRelationKeys.length) mappedPath.pinnedRelationKeys = pinnedRelationKeys
      else delete mappedPath.pinnedRelationKeys
      return mappedPath
    }),
    props: source.props.map(copyProp),
    lights: source.lights.map(light => ({ ...light, ...identity(light, 'light'), roomId: unique(roomsById, light.roomId) })),
    privacyMasks: source.privacyMasks.map(mask => ({ ...mask, ...identity(mask, 'mask') })),
    notes: source.notes.map(note => ({ ...note, ...layerOnFloor(note), id: sceneryIds.notes.get(note.id)! })),
  }
  const content = transformContent(mapped, point, turns, elevationOffset)
  if (!replacing) assertAssemblyFits(content, target, floors, target.grid)
  const doc = mergeContent({ ...target, assets, floors, layers, assemblies: [...target.assemblies ?? [], assembly, ...groups] }, content)
  const duplicate = options.duplicateFrom
  if (duplicate) assembly.scenery = remapSceneryBaseline(duplicate.scenery, sceneryIds,
    id => id === duplicate.editLayerId ? assembly.editLayerId : layerIds.get(id), fixFootprint)
  else if (options.source) assembly.scenery = createSceneryBaseline(doc, assembly, source, content, sceneryIds)
  return { assembly, doc: replacing ? doc : expandPlacedFloors(doc, content), alignedFloors: new Set(floorsById.values()) }
}

/** Preview and commit use the same geometry, elevation, asset and collision checks. */
function requireCompatibleMap(target: WorldDocumentV2, source: WorldDocumentV2, updating = false) {
  if (target.id === source.id) throw new Error('请选择本地库中的另一张地图。可在本图复制已放置的建筑。')
  if ((!updating && source.packId !== target.packId) || source.packId === 'miniatures' || target.packId === 'miniatures') throw new Error('两张地图需要使用同一个地图主题，才能保留地面和材质。')
  if (source.floors.some(hasNonFlatHeightfield)) throw new Error('来源地图有起伏地表。请先把建筑拆成平整的独立地图。')
}

export function planAssemblyImport(target: WorldDocumentV2, source: WorldDocumentV2, input: AssemblyImportV2, reservedIds?: ReadonlySet<Id>) {
  requireCompatibleMap(target, source)
  const content = sourceSpatialContent(source, !!input.includeBaseGround)
  const sourceAnchor = getAssemblySourceAnchor(source, input.sourceFloorId, !!input.includeBaseGround)
  return copyPlacement(target, content, input, input.sourceFloorId, sourceAnchor, {
    source: { mapId: source.id, floorId: input.sourceFloorId, anchorMm: sourceAnchor, updatedAt: input.sourceUpdatedAt,
      includeBaseGround: input.includeBaseGround },
  }, reservedIds)
}

function requireEditableLayers(layers: UserLayerV2[]) {
  if (layers.some(layer => layer.locked)) throw new Error('建筑内有已锁定的图层。请先解锁对应图层。')
}

export function planAssemblyMove(doc: WorldDocumentV2, id: Id, input: AssemblyPlacementV2, references: readonly AssemblyReferenceV2[] = []) {
  const group = findAssembly(doc, id)
  checkPlacement(input)
  if (group.floorId !== input.floorId) throw new Error('移动建筑时请保持参考楼层。需要改变高程时，可拆成新图后重新放置。')
  const { groups, layers, content } = assemblyMembers(doc, group, true)
  requireEditableLayers(layers)
  const turns = addQuarterTurns(input.quarterTurns, -group.quarterTurns)
  const point = assemblyPointTransform(group.anchorMm, input.anchorMm, turns)
  const moved = transformContent(content, point, turns)
  assertAssemblyFits(moved, replaceContent(doc, content), doc.floors, doc.grid)
  const assemblies = doc.assemblies!.map(item => groups.has(item.id)
    ? { ...item, anchorMm: point(item.anchorMm), quarterTurns: addQuarterTurns(item.quarterTurns, turns) } : item)
  const next = replaceContent({ ...doc, assemblies }, content, moved)
  const candidate = expandPlacedFloors(next, moved)
  assertAssemblyLinksCanMove(doc, candidate, content, moved, references)
  return { assembly: assemblies.find(item => item.id === id)!, doc: candidate }
}

/** Detach edited geometry and its media into a map with its own identity and no outside links. */
export function detachAssemblyMap(doc: WorldDocumentV2, id: Id, mapId: Id, name?: string): WorldDocumentV2 {
  if (!mapId || worldEntityIds(doc).has(mapId) || doc.layers?.some(layer => layer.id === mapId)) throw new Error('独立地图需要不同的标识。')
  const group = findAssembly(doc, id)
  const { groups, layers, content, floorIds } = assemblyMembers(doc, group, true)
  const floors = doc.floors.filter(floor => floorIds.has(floor.id)).map(floor => {
    const boundsMm = publicContentBounds(doc, content, floor.id) ?? { ...group.anchorMm, width: 1, height: 1 }
    return { id: floor.id, name: floor.name, index: floor.index, elevationMm: floor.elevationMm, boundsMm }
  })
  const standaloneLayers = layers.filter(layer => layer.id !== group.editLayerId).map(layer => layer.assemblyId === id ? { ...layer, assemblyId: undefined } : layer)
  const detachLayer = <T extends { layerId?: Id }>(entity: T): T => entity.layerId === group.editLayerId ? { ...entity, layerId: undefined } : entity
  const streetIds = new Set(content.paths.map(path => path.id))
  return {
    ...doc, ...content, id: mapId, name: assemblyName(name ?? group.name), floors, extensions: undefined, extras: undefined, regions: undefined, districts: undefined,
    assemblies: [...groups.values()].filter(item => item.id !== id).map(item => item.parentId === id ? { ...item, parentId: undefined } : item),
    layers: standaloneLayers,
    rooms: content.rooms.map(room => detachLayer(room.address && !streetIds.has(room.address.streetId)
      ? { ...room, address: undefined } : room)), walls: content.walls.map(detachLayer), terrainAreas: content.terrainAreas.map(detachLayer),
    paths: content.paths.map(detachLayer), props: content.props.map(prop => ({ ...detachLayer(prop), extras: undefined })),
    lights: content.lights.map(detachLayer), privacyMasks: content.privacyMasks.map(detachLayer), notes: content.notes.map(detachLayer),
    assets: Object.fromEntries([...usedAssets(content)].map(assetId => [assetId, getAsset(doc, assetId)])),
  }
}

export function planAssemblyDuplicate(doc: WorldDocumentV2, id: Id, input: AssemblyPlacementV2, reservedIds?: ReadonlySet<Id>) {
  const group = findAssembly(doc, id)
  const allocate = createWorldIdAllocator(doc, reservedIds)
  const source = detachAssemblyMap(doc, id, allocate('map'), `${group.name.slice(0, 97)} 副本`)
  return copyPlacement(doc, source, input, group.floorId, group.anchorMm, { source: group.source, parentId: group.parentId, duplicateFrom: group }, reservedIds)
}

function boundsContainPoint(bounds: BoundsMm, { x, y }: PointMm) {
  return x >= bounds.x && x <= bounds.x + bounds.width && y >= bounds.y && y <= bounds.y + bounds.height
}

function assertNoLinkedEntrance(doc: WorldDocumentV2, content: AssemblyContent, references: readonly AssemblyReferenceV2[], message: string) {
  if (!references.length) return
  const doorIds = new Set(content.walls.flatMap(wall => wall.openings.map(opening => opening.id)))
  for (const anchor of references) {
    if ('openingId' in anchor) {
      if (!doorIds.has(anchor.openingId)) continue
    } else {
      const bounds = assemblyContentBoundsMm(content, anchor.floorId, doc.grid)
      if (!bounds || !boundsContainPoint(bounds, anchor.pointMm)) continue
    }
    throw new Error(message)
  }
}

function canResolveAssemblyDoor(doc: WorldDocumentV2, floorId: Id, openingId: Id, audience: Audience) {
  if (!doc.floors.some(floor => floor.id === floorId)) return false
  const view = filterWorldForAudience({ ...doc, extensions: undefined }, audience, floorId)
  for (const wall of view.walls) {
    const door = wall.openings.find(opening => opening.id === openingId && opening.kind === 'door')
    if (!door) continue
    const ratio = door.centerOffsetMm / wallLengthMm(wall)
    const point = { x: Math.round(wall.startMm.x + ratio * (wall.endMm.x - wall.startMm.x)),
      y: Math.round(wall.startMm.y + ratio * (wall.endMm.y - wall.startMm.y)) }
    return boundsContainPoint(view.boundsMm, point) && (audience === 'gm' || (!view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
      && !doc.rooms.some(room => room.floorId === floorId && room.visibility === 'gm' && pointInPolygonMm(point, room.polygonMm))))
  }
  return false
}

function assertAssemblyLinksCanMove(
  doc: WorldDocumentV2, candidate: WorldDocumentV2, content: AssemblyContent, moved: AssemblyContent, references: readonly AssemblyReferenceV2[],
) {
  if (!references.length) return
  const points = references.filter(anchor => 'pointMm' in anchor)
  const pointError = '建筑范围内有关联的固定点位。请先调整「跨图入口」里的落点，或改用门作为入口。'
  assertNoLinkedEntrance(doc, content, points, pointError)
  assertNoLinkedEntrance(candidate, moved, points, pointError)
  const doorIds = new Set(moved.walls.flatMap(wall => wall.openings.map(opening => opening.id)))
  const unavailable = (floorId: Id, openingId: Id, audience: Audience) => canResolveAssemblyDoor(doc, floorId, openingId, audience)
    && !canResolveAssemblyDoor(candidate, floorId, openingId, audience)
  for (const ref of references) {
    if (!('openingId' in ref) || !doorIds.has(ref.openingId)) continue
    if (unavailable(ref.floorId, ref.openingId, 'gm') || (ref.visibility === 'public' && unavailable(ref.floorId, ref.openingId, 'player'))) {
      throw new Error('移动会使关联门无法使用。请选择地图范围内且符合入口可见性的位置，或先调整「跨图入口」里的关联。')
    }
  }
}

function memberIds({ groups, layers, content }: ReturnType<typeof assemblyMembers>) {
  const ids = new Set<Id>([...groups.keys(), ...layers.map(layer => layer.id), ...content.walls.flatMap(wall => wall.openings.map(opening => opening.id))])
  for (const key of contentKeys) for (const entity of content[key]) ids.add(entity.id)
  return ids
}

function assertNoScriptReferences(doc: WorldDocumentV2, ids: ReadonlySet<Id>, message: string) {
  const usesMemberId = (value: unknown): boolean => typeof value === 'string' ? ids.has(value)
    : !!value && typeof value === 'object' && Object.entries(value).some(([key, child]) => ids.has(key) || usesMemberId(child))
  if (usesMemberId(doc.extensions) || usesMemberId(doc.extras) || doc.props.some(prop => !ids.has(prop.id) && usesMemberId(prop.extras))) {
    throw new Error(message)
  }
}

/** Match source scenery by its persisted binding and structural members by name or geometry. */
function updateAssemblyTheme(
  before: WorldDocumentV2, group: AssemblyV2, previous: AssemblyContent, after: WorldDocumentV2, incoming: AssemblyContent,
  sourcePackId: string, preserveTheme: boolean,
): WorldDocumentV2 {
  const bindings = collectUnmodifiedSceneryBindings(after)
  const previousProps = new Map(previous.props.map(prop => [prop.id, prop]))
  const propsBySource = new Map(group.scenery?.props.map(binding => [binding.sourceId, binding.localId === undefined ? undefined : previousProps.get(binding.localId)]))
  const fresh = after.assemblies?.find(item => item.id === group.id)
  const propsByLocal = new Map(fresh?.scenery?.props.map(binding => [binding.localId, propsBySource.get(binding.sourceId)]))
  const roomIds = new Map<Id, Id>()
  const geometry = (entity: object) => {
    if ('polygonMm' in entity) return entity.polygonMm
    if ('centerlineMm' in entity) return entity.centerlineMm
    if ('startMm' in entity && 'endMm' in entity) return [entity.startMm, entity.endMm]
  }
  const migrate = <T extends { id: Id; packId?: string }>(entities: T[], originals: T[], kind: keyof AssemblyContent): T[] => {
    const remaining = new Set(originals)
    return entities.map(entity => {
      let original: T | undefined
      if (preserveTheme) {
        if (kind === 'props' && group.scenery) original = propsByLocal.get(entity.id) as T | undefined
        else {
          original = [...remaining].find(item => 'name' in entity && 'name' in item && entity.name === item.name)
            ?? [...remaining].find(item => geometry(entity) !== undefined && sameJsonValue(geometry(entity), geometry(item)))
          if (!original && kind === 'walls' && 'roomIds' in entity) original = [...remaining].find(item => 'roomIds' in item
            && sameJsonValue((entity.roomIds as Id[]).map(id => roomIds.get(id)).toSorted(), (item.roomIds as Id[]).toSorted()))
          original ??= [...remaining].find(item => !('kind' in entity) || ('kind' in item && entity.kind === item.kind))
        }
      }
      if (original) remaining.delete(original)
      if (kind === 'rooms' && original) roomIds.set(entity.id, original.id)
      const packId = preserveTheme ? original?.packId : entity.packId ?? (sourcePackId !== before.packId ? sourcePackId : undefined)
      const next = { ...entity }
      if (packId === undefined) delete next.packId
      else next.packId = packId
      if ('category' in next) {
        const prop = next as T & PropV2
        if (!prop.token && !prop.modelAssetId && !prop.textureAssetId && !prop.sideTextureAssetId
          && (prop.nameOrigin === 'catalog' || (prop.nameOrigin === undefined
            && isPackDefaultPropName(prop.name, prop.category, entity.packId ?? sourcePackId)))) {
          prop.name = getPackPropLabel(packId ?? before.packId, prop.category)
        }
      }
      return next
    })
  }
  const rooms = migrate(incoming.rooms, previous.rooms, 'rooms')
  const content = { ...incoming, rooms, buildings: migrate(incoming.buildings, previous.buildings, 'buildings'),
    walls: migrate(incoming.walls, previous.walls, 'walls'), props: migrate(incoming.props, previous.props, 'props'),
    paths: migrate(incoming.paths, previous.paths, 'paths'), terrainAreas: migrate(incoming.terrainAreas, previous.terrainAreas, 'terrainAreas') }
  return rebaseSceneryBindings(replaceContent(after, incoming, content), bindings)
}

/** Check known references before replacing geometry whose regenerated IDs cannot be reused. */
export function planAssemblyUpdate(
  doc: WorldDocumentV2, id: Id, source: WorldDocumentV2, updatedAt: number, references: readonly AssemblyReferenceV2[],
  mode: AssemblySceneryMode = 'source', reservedIds?: ReadonlySet<Id>, options: AssemblyUpdateOptions = {},
) {
  const root = findAssembly(doc, id)
  const origin = root.source
  if (!origin || source.id !== origin.mapId || (origin.updatedAt !== undefined && updatedAt <= origin.updatedAt)) {
    throw new Error('没有可用于此建筑的来源新版。')
  }
  const originAnchor = origin.anchorMm
  if (!originAnchor || !source.floors.some(floor => floor.id === origin.floorId)) {
    throw new Error('找不到初始对齐楼层或锚点。新版可另存为副本。')
  }
  requireCompatibleMap(doc, source, true)
  if (mode === 'keep-local') {
    const issue = assemblySceneryKeepIssue(doc, root, source)
    if (issue) throw new Error(issue)
  }
  const members = assemblyMembers(doc, root, true)
  const { groups, layers, content } = members
  requireEditableLayers(layers)
  const linkError = '该建筑范围有关联入口或落点。请先调整关联，或将新版另存为副本。'
  assertNoLinkedEntrance(doc, content, references, linkError)
  const replacedIds = memberIds(members)
  replacedIds.delete(root.id)
  replacedIds.delete(root.editLayerId)

  const next = replaceContent(doc, content)
  const layerIds = new Set(layers.map(layer => layer.id))
  const withoutGroup = { ...next, assemblies: doc.assemblies!.filter(group => !groups.has(group.id)),
    layers: doc.layers?.filter(layer => layer.id === root.editLayerId || !layerIds.has(layer.id)) }
  const reserved = new Set([...reservedIds ?? [], ...worldEntityIds(doc), ...layerIds])
  const result = copyPlacement(withoutGroup, sourceSpatialContent(source, !!origin.includeBaseGround), root, origin.floorId,
    originAnchor, { parentId: root.parentId, source: { ...origin, updatedAt }, replace: root }, reserved)
  const freshContent = assemblyMembers(result.doc, result.assembly).content
  if (source.packId !== doc.packId) {
    result.doc = updateAssemblyTheme(doc, root, content, result.doc, freshContent, source.packId, options.preserveTheme ?? true)
  }
  result.assembly = findAssembly(result.doc, root.id)
  const overlay = reconcileAssemblyScenery(doc, root, content, result.doc, result.assembly.scenery!, freshContent.rooms, result.alignedFloors, mode)
  result.assembly.scenery = overlay.scenery
  for (const entity of overlay.retainedIds) replacedIds.delete(entity)
  const stillUsedLayers = new Set([...overlay.props, ...overlay.notes].flatMap(entity => overlay.retainedIds.has(entity.id) ? [entity.layerId] : []))
  const retainedLayers = layers.filter(layer => layer.id !== root.editLayerId && stillUsedLayers.has(layer.id))
  for (const layer of retainedLayers) replacedIds.delete(layer.id)
  assertNoScriptReferences(doc, replacedIds, '本图的脚本或扩展引用了将被替换的建筑对象。请调整引用或将新版另存为副本。')

  const placed = { ...result.doc, props: overlay.props, notes: overlay.notes, layers: [...result.doc.layers!, ...retainedLayers] }
  const placedContent = assemblyMembers(placed, result.assembly).content
  assertNoLinkedEntrance(placed, placedContent, references, linkError)
  assertAssemblyFits(placedContent, withoutGroup, placed.floors, placed.grid)
  const order = new Map(doc.assemblies!.map((group, index) => [group.id, index]))
  const rootIndex = order.get(root.id)!
  placed.assemblies!.sort((a, b) => (order.get(a.id) ?? rootIndex) - (order.get(b.id) ?? rootIndex))
  return { assembly: result.assembly, doc: expandPlacedFloors(placed, placedContent), sceneryChanges: overlay.changes }
}

export function planAssemblyRemove(doc: WorldDocumentV2, id: Id, references: readonly AssemblyReferenceV2[]): WorldDocumentV2 {
  const members = assemblyMembers(doc, findAssembly(doc, id), true)
  const { groups, layers, content } = members
  requireEditableLayers(layers)
  assertNoLinkedEntrance(doc, content, references, '该建筑范围有关联入口或落点。请先在「跨图入口」移除或改设关联，再删除建筑。')
  assertNoScriptReferences(doc, memberIds(members), '本图的脚本或扩展引用了建筑内的对象。请先处理这些引用，再删除建筑。')
  const next = replaceContent(doc, content)
  const removedLayers = new Set(layers.map(layer => layer.id))
  return { ...next, assemblies: doc.assemblies!.filter(item => !groups.has(item.id)), layers: doc.layers?.filter(layer => !removedLayers.has(layer.id)) }
}

/** A single-floor deliverable keeps the visible slice editable and drops group metadata from other floors. */
export function retainFloorAssemblies(doc: WorldDocumentV2, floorId: Id): WorldDocumentV2 {
  if (!doc.assemblies?.length) return doc
  const used = new Set<Id>()
  for (const key of contentKeys) for (const entity of doc[key]) {
    if (entity.floorId === floorId && 'layerId' in entity && entity.layerId !== undefined) used.add(entity.layerId)
  }
  const owners = new Set((doc.layers ?? []).flatMap(layer => layer.assemblyId && used.has(layer.id) ? [layer.assemblyId] : []))
  const groups = new Map(doc.assemblies.map(group => [group.id, group]))
  for (const id of owners) {
    const parentId = groups.get(id)?.parentId
    if (parentId) owners.add(parentId)
  }
  return {
    ...doc, assemblies: doc.assemblies.filter(group => owners.has(group.id)).map(group => ({ ...group, floorId, source: undefined, scenery: undefined })),
    layers: doc.layers?.filter(layer => layer.assemblyId === undefined || owners.has(layer.assemblyId)),
  }
}
