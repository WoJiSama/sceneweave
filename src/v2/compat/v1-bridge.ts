import { strFromU8, unzipSync } from 'fflate'
import polygonClipping from 'polygon-clipping'
import type { Polygon } from 'polygon-clipping'
import { sha256Bytes } from '../../shared/project/binary.js'
import { inspectImageBytes } from '../../shared/project/image-bytes.js'
import { PACKAGE_LIMITS } from '../../shared/project/limits.js'
import { pointInPolygonMm } from '../core/audience.js'
import { assertSafeJsonKeys, parseWorldBlueprint } from '../core/validate.js'
import type {
  BoundsMm, BuildingV2, EmbeddedAssetV2, EnvironmentV2, FloorV2, Id, LightV2, MaterialCategory,
  NoteV2, OpeningV2, PathV2, PointMm, PrivacyMaskV2, PropCategory, PropGlowV2, PropV2, PropVolumeKind,
  RoofSpecV2, RoomV2, TerrainAreaV2, Visibility, WallStyleKind, WallV2, WorldDocumentV2,
} from '../core/world.js'

type JsonObject = Record<string, unknown>
type Collection = ReadonlyMap<Id, JsonObject>
type AssetResource = { mimeType: string; dataUrl: string }
type InspectedAssetResource = AssetResource & { pixelWidth?: number; pixelHeight?: number }
type BridgeOptions = { packId?: string }
type RoomSource = { room: RoomV2; vertices: Id[]; materialLabel: string }
type TerrainSource = { area: TerrainAreaV2; styled: boolean }
type WallSource = { wall: WallV2; materialLabel: string }

function record(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

function collection(value: unknown): Map<Id, JsonObject> {
  const rows = Array.isArray(value) ? value.map(item => [undefined, item] as const) : Object.entries(record(value))
  const result = new Map<Id, JsonObject>()
  for (const [key, value] of rows) {
    const item = record(value)
    const id = text(item.id) ?? key
    if (!id) throw new Error('Missing ID in v1 scene collection')
    if (result.has(id)) throw new Error(`Duplicate ID in v1 scene collection: ${id}`)
    result.set(id, item)
  }
  return result
}

const text = (value: unknown) => typeof value === 'string' && value.length ? value : undefined
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
const flag = (value: unknown, fallback = false) => typeof value === 'boolean' ? value : fallback
const visibility = (value: unknown): Visibility => value === 'gm' ? 'gm' : 'public'

function field<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
  return choices.find(choice => choice === value)
}

function point(value: unknown): PointMm | undefined {
  const raw = record(value)
  const x = integer(raw.x ?? raw.xMm)
  const y = integer(raw.y ?? raw.yMm)
  return x === undefined || y === undefined ? undefined : { x, y }
}

function requiredPoint(value: unknown, id: Id): PointMm {
  const position = point(value)
  if (!position) throw new Error(`Missing integer-millimetre position for v1 entity: ${id}`)
  return position
}

function points(value: unknown): PointMm[] {
  if (!Array.isArray(value)) return []
  return value.map(vertex => requiredPoint(record(vertex).positionMm ?? vertex, 'polygon or path vertex'))
}

function bounds(value: unknown): BoundsMm | undefined {
  const raw = record(value)
  const origin = point(raw)
  const width = integer(raw.width)
  const height = integer(raw.height)
  return origin && width !== undefined && height !== undefined ? { ...origin, width, height } : undefined
}

function center(positions: PointMm[]): PointMm | undefined {
  if (!positions.length) return undefined
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { x, y } of positions) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { x: Math.round(minX + (maxX - minX) / 2), y: Math.round(minY + (maxY - minY) / 2) }
}

function polygon(pointsMm: PointMm[]): Polygon {
  return [pointsMm.map(({ x, y }) => [x, y])]
}

function hasArea(ring: PointMm[]): boolean {
  if (ring.length < 3) return false
  const origin = ring[0]
  let doubleArea = 0
  for (let i = 1; i < ring.length - 1; i++) {
    const a = ring[i]
    const b = ring[i + 1]
    doubleArea += (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x)
  }
  return doubleArea !== 0
}

function label(...parts: unknown[]): string {
  return parts.flat().filter(part => typeof part === 'string').join(' ').toLowerCase().replace(/[^a-z0-9\p{Script=Han}]+/gu, ' ')
}

function surface(materials: Collection, style: unknown, directId?: unknown) {
  const id = text(record(record(record(style).base).materialRef).id) ?? text(directId)
  const material = materials.get(id ?? '')
  return { label: label(id, material?.name, material?.tags), textureAssetId: text(material?.textureAssetId) }
}

function floorMaterial(value: string): MaterialCategory {
  if (/\b(?:oak|planks?|boards?|wood)\b|橡木|木板/.test(value)) return 'wood-floor'
  if (/\bbasalt\b|玄武岩/.test(value)) return 'basalt-floor'
  if (/\b(?:earth|soil|dirt|loam)\b|土面|土地/.test(value)) return 'dirt-floor'
  return 'stone-floor'
}

function groundMaterial(value: string): MaterialCategory {
  if (/\bmoss\b|苔/.test(value)) return 'ground-moss'
  if (/\b(?:loam|soil|earth|dirt)\b|土面|腐殖/.test(value)) return 'ground-loam'
  if (/\b(?:gravel|pebble|shingle)\b|砾|碎石/.test(value)) return 'ground-gravel'
  if (/\b(?:rock|stone|basalt|limestone)\b|岩|石材/.test(value)) return 'ground-rock'
  return 'ground-grass'
}

function buildingStyle(value: string): WallStyleKind | undefined {
  if (/\b(?:ruins?|crypt|abbey)\b|墓库|墓室|遗迹/.test(value)) return 'ruins-stone'
  if (/\b(?:wilderness|cabin|weathered boards)\b|巡林|小屋/.test(value)) return 'timber-cabin'
  if (/\b(?:tavern|inn|house)\b|酒馆|旅舍/.test(value)) return 'tavern-masonry'
  return undefined
}

function defaultRoof(style: WallStyleKind): RoofSpecV2 {
  if (style === 'ruins-stone') {
    return { style: 'flat', material: 'stone', overhangMm: 180, pitchDeg: 0, ridgeAxis: 'auto', hasChimney: false }
  }
  if (style === 'timber-cabin') {
    return { style: 'gable', material: 'wood-shingle', overhangMm: 450, pitchDeg: 34, ridgeAxis: 'auto', hasChimney: true }
  }
  return { style: 'gable', material: 'terracotta', overhangMm: 420, pitchDeg: 33, ridgeAxis: 'auto', hasChimney: true }
}

function edgeKey(floorId: Id, a: Id, b: Id): string {
  return JSON.stringify(a < b ? [floorId, a, b] : [floorId, b, a])
}

function roomIdsByEdge(rooms: RoomSource[]): Map<string, Id[]> {
  const adjacent = new Map<string, Id[]>()
  for (const { room, vertices } of rooms) for (let i = 0; i < vertices.length; i++) {
    const key = edgeKey(room.floorId, vertices[i], vertices[(i + 1) % vertices.length])
    const ids = adjacent.get(key)
    if (ids) ids.push(room.id)
    else adjacent.set(key, [room.id])
  }
  return adjacent
}

function openingOnWall(id: Id, raw: JsonObject, wall: WallV2, startId: Id, endId: Id): OpeningV2 {
  const reference = text(raw.offsetReferenceVertexId) ?? startId
  if (reference !== startId && reference !== endId) throw new Error(`Invalid v1 opening reference: ${id}`)
  const widthMm = integer(raw.widthMm) ?? 0
  // V1 stores the distance to the near edge from its selected wall endpoint.
  const offsetFromReference = (integer(raw.offsetMm) ?? 0) + widthMm / 2
  const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
  const kind = raw.kind === 'window' ? 'window' : 'door'
  const vertical = record(raw.vertical)
  return {
    id, wallId: wall.id, kind, centerOffsetMm: reference === startId ? offsetFromReference : length - offsetFromReference,
    widthMm, sillMm: integer(vertical.sillMm) ?? (kind === 'window' ? 900 : 0),
    heightMm: integer(vertical.heightMm) ?? (kind === 'window' ? 1000 : 2000),
    state: raw.state === 'open' ? 'open' : 'closed', locked: flag(raw.locked), secret: flag(raw.secret), revealed: flag(raw.revealed),
  }
}

function groupBuildings(rooms: RoomSource[], walls: WallSource[], sceneName: string, sceneStyle: WallStyleKind): BuildingV2[] {
  const parents = new Map(rooms.map(({ room }) => [room.id, room.id]))
  function root(id: Id): Id {
    let current = id
    while (parents.get(current) !== current) current = parents.get(current)!
    parents.set(id, current)
    return current
  }
  const vertexOwners = new Map<string, Id>()
  for (const { room, vertices } of rooms) for (const vertexId of vertices) {
    const key = JSON.stringify([room.floorId, vertexId])
    const owner = vertexOwners.get(key)
    if (owner) parents.set(root(room.id), root(owner))
    else vertexOwners.set(key, room.id)
  }
  const groups = new Map<Id, RoomSource[]>()
  for (const source of rooms) {
    const groupId = root(source.room.id)
    const group = groups.get(groupId)
    if (group) group.push(source)
    else groups.set(groupId, [source])
  }
  const wallsByGroup = new Map<Id, WallSource[]>()
  for (const source of walls) {
    const [roomId] = source.wall.roomIds
    if (!roomId) continue
    const groupId = root(roomId)
    const groupWalls = wallsByGroup.get(groupId)
    if (groupWalls) groupWalls.push(source)
    else wallsByGroup.set(groupId, [source])
  }
  return [...groups].map(([groupId, group], index) => {
    const first = group[0].room
    const publicRoom = group.find(({ room }) => room.visibility === 'public')?.room
    const groupWalls = wallsByGroup.get(groupId) ?? []
    const evidence = group.map(({ room, materialLabel }) => label(room.purpose, materialLabel))
    const wallStyle = buildingStyle(label(...groupWalls.map(({ materialLabel }) => materialLabel), ...evidence)) ?? sceneStyle
    const id = `building:${index + 1}`
    for (const { room } of group) room.buildingId = id
    for (const { wall } of groupWalls) {
      wall.buildingId = id
      wall.style = wallStyle
    }
    return {
      id, floorId: first.floorId, name: groups.size === 1 ? sceneName : (publicRoom ?? first).name,
      roomIds: group.map(({ room }) => room.id), wallStyle, roof: defaultRoof(wallStyle), visibility: publicRoom ? 'public' : 'gm',
    }
  })
}

function touchesGround(position: PointMm, outline: PointMm[]): boolean {
  return pointInPolygonMm(position, outline) || outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length]
    return (b.x - a.x) * (position.y - a.y) === (b.y - a.y) * (position.x - a.x)
      && position.x >= Math.min(a.x, b.x) && position.x <= Math.max(a.x, b.x)
      && position.y >= Math.min(a.y, b.y) && position.y <= Math.max(a.y, b.y)
  })
}

function pathElevation(raw: JsonObject, bridge: boolean, line: PointMm[], floorId: Id, terrain: ReadonlyMap<Id, TerrainSource>): number {
  const authored = integer(raw.elevationMm ?? raw.groundElevationMm)
  const bridgeData = record(record(raw.assembly).bridge)
  const support = Array.isArray(raw.supportRefs) ? raw.supportRefs : []
  const elevationBySupport = support.flatMap(ref => {
    const area = terrain.get(text(record(ref).id) ?? '')?.area
    return area?.floorId === floorId && area.kind === 'ground' ? [area.elevationMm] : []
  })
  if (!bridge) return authored ?? (elevationBySupport.length ? Math.max(...elevationBySupport) : 0)

  const links = record(bridgeData.roadLinks)
  const banks = [line[0], line[line.length - 1], point(record(links.start).restMm), point(record(links.end).restMm)]
  const bankElevations = [...terrain.values()].flatMap(({ area }) =>
    area.floorId === floorId && area.kind === 'ground'
      && banks.some(bank => bank && touchesGround(bank, area.polygonMm)) ? [area.elevationMm] : [])
  const landElevations = [...elevationBySupport, ...bankElevations]
  return Math.max(landElevations.length ? Math.max(...landElevations) : 0,
    authored ?? -Infinity, integer(bridgeData.elevationMm) ?? -Infinity)
}


const propMatchers: ReadonlyArray<readonly [PropCategory, RegExp]> = [
  ['open-cask', /\bopen (?:cask|barrel)\b|敞口.*桶/],
  ['stove-masonry', /\b(?:stove|hearth|fireplace)\b|炉灶|石灶|壁炉/],
  ['counter-kitchen', /\b(?:counter|prep station)\b|备餐台|柜台/],
  ['watch-table', /\b(?:watch|writing|desk) table\b|记录.*桌/],
  ['stone-bench', /\bstone bench\b|石凳/],
  ['bedroll', /\b(?:bedroll|sleeping bag)\b|铺盖|睡袋/],
  ['bed', /\b(?:beds?|cot)\b|木框床|窄铺|卧床/],
  ['cauldron', /\b(?:cauldron|cooking pot)\b|铁锅|坩埚/],
  ['grain-sack', /\b(?:grain sack|sack)\b|粮袋|麻袋/],
  ['tableware', /\b(?:tableware|meal|plates|cutlery)\b|餐具/],
  ['barrel', /\b(?:barrels?|cask)\b|木桶|酒桶/],
  ['crate', /\b(?:crates?|chest)\b|木箱|补给箱/],
  ['market-stall', /\b(?:market stall|vendor booth)\b|摊位/],
  ['anvil', /\banvil\b|铁砧/],
  ['forge', /\bforge\b|锻炉/],
  ['tool-rack', /\btool rack\b|工具架/],
  ['fallen-log', /\b(?:fallen log|fallen tree|log)\b|倒木/],
  ['dead-tree', /\b(?:dead tree|snag)\b|枯树/],
  ['willow-tree', /\bwillow\b|柳树|柳冠/],
  ['pine-tree', /\b(?:pine|fir|spruce|conifer)\b|松树|松冠|针松/],
  ['broadleaf-tree', /\b(?:broadleaf|birch|deciduous|spreading oak|maple)\b|阔叶|桦|阔冠栎/],
  ['fern', /\bfern\b|蕨/],
  ['shrub', /\b(?:shrub|thicket|bush)\b|灌丛|灌木/],
  ['grass-tuft', /\b(?:grass|tuft|sedge)\b|草簇/],
  ['flower-patch', /\b(?:flowers?|blossom)\b|花丛/],
  ['boulder', /\b(?:boulder|rock)\b|巨石/],
  ['tent', /\btent\b|帐篷|营帐/],
  ['campfire', /\b(?:campfire|camp fire|fire pit)\b|营火/],
  ['trail-sign', /\b(?:trail sign|signpost)\b|路标/],
  ['rucksack', /\b(?:rucksack|backpack)\b|背囊|背包/],
  ['map-roll', /\b(?:map roll|rolled map)\b|卷边地图|地图卷/],
  ['bridge-rail', /\b(?:bridge rail|railing)\b|护栏/],
  ['sarcophagus', /\b(?:sarcophagus|stone coffin)\b|石棺/],
  ['grave-slab', /\b(?:grave slab|gravestone|tombstone)\b|墓碑|墓板/],
  ['broken-statue', /\bstatue\b|石像/],
  ['stone-altar', /\baltar\b|祭台/],
  ['brazier', /\bbrazier\b|火盆/],
  ['candle-cluster', /\bcandles?\b|蜡烛|残烛/],
  ['burial-urn', /\burn\b|骨灰罐/],
  ['ceremony-basin', /\b(?:ceremony basin|lustral basin|stone basin)\b|石盆/],
  ['column-base', /\b(?:column base|pier base)\b|柱基座|柱础/],
  ['fallen-column', /\b(?:fallen column|broken column)\b|倒地柱|倒塌.*柱/],
  ['rubble-pile', /\b(?:rubble|debris)\b|瓦砾|碎石堆/],
  ['iron-cage', /\bcage\b|铁笼/],
  ['chain-ring', /\bchain ring\b|铁链环/],
  ['lantern', /\b(?:lantern|torch|lamp)\b|提灯|灯笼|火把/],
  ['wooden-bench', /\bbench\b|长凳/],
  ['stool', /\b(?:stool|chair)\b|圆凳|木凳|椅子/],
  ['trestle-table', /\btable\b|餐桌|木桌/],
]

const volumeKinds = ['flat', 'box', 'table', 'seat', 'round', 'rock', 'tree', 'tent', 'rail', 'lamp'] as const
const volumeCategories: Partial<Record<PropVolumeKind, PropCategory>> = {
  rail: 'bridge-rail', tree: 'broadleaf-tree', table: 'trestle-table', seat: 'stool', rock: 'boulder', tent: 'tent', lamp: 'lantern',
}
const defaultPropHeights: Partial<Record<PropCategory, number>> = {
  'trestle-table': 780, 'watch-table': 780, 'counter-kitchen': 910, 'stove-masonry': 1000,
  'wooden-bench': 460, 'stone-bench': 480, stool: 450, bed: 500, barrel: 900, 'open-cask': 950,
  crate: 600, 'grain-sack': 500, lantern: 320, tableware: 100, 'map-roll': 30, cauldron: 550,
  'pine-tree': 4800, 'broadleaf-tree': 4200, 'willow-tree': 4500, 'dead-tree': 3600, shrub: 650,
  fern: 330, 'grass-tuft': 180, 'flower-patch': 230, boulder: 800, 'fallen-log': 450, tent: 1800,
  campfire: 310, bedroll: 145, 'trail-sign': 1180, rucksack: 600, 'bridge-rail': 1050,
  sarcophagus: 850, 'grave-slab': 140, 'broken-statue': 1520, 'stone-altar': 1040, brazier: 660,
  'candle-cluster': 190, 'burial-urn': 720, 'ceremony-basin': 390, 'column-base': 780, 'fallen-column': 480,
  'rubble-pile': 330, 'iron-cage': 1450, 'chain-ring': 160,
}

function classifyProp(raw: JsonObject, definition: JsonObject, assetName: unknown, id: Id, volume: PropVolumeKind | undefined): PropCategory {
  if (volume === 'rail') return 'bridge-rail'
  const sources = [label(record(raw.definitionRef).id, definition.catalogId), label(raw.name, definition.name),
    label(id, assetName), label(raw.tags, definition.tags)]
  for (const value of sources) {
    const match = propMatchers.find(([, pattern]) => pattern.test(value))
    if (match) return match[0]
  }
  return volume ? (volumeCategories[volume] ?? 'generic') : 'generic'
}

function toGlow(value: unknown): PropGlowV2 | null | undefined {
  if (value === null) return null
  const raw = record(value)
  const color = text(raw.color)
  const radiusMm = integer(raw.radiusMm)
  const intensity = finite(raw.intensity)
  if (color && radiusMm !== undefined && intensity !== undefined) return { color, radiusMm, intensity, flicker: 0.14 }
  return undefined
}

function toProp(id: Id, raw: JsonObject, definition: JsonObject, isDecoration: boolean, floorId: Id, elevationMm: number): PropV2 {
  const appearance = record(raw.appearance ?? definition.defaultAppearance)
  const volume = record(raw.volume ?? definition.defaultVolume)
  const volumeKind = field(volume.kind, volumeKinds)
  const textureAssetId = text(appearance.assetId)
  const category = classifyProp(raw, definition, appearance.symbol ?? textureAssetId, id, volumeKind)
  const footprint = record(raw.footprintMm ?? definition.defaultFootprintMm)
  const visual = record(raw.visualBoundsMm ?? definition.defaultVisualBoundsMm)
  const tree = volumeKind === 'tree' || category.endsWith('-tree')
  const planar = tree ? visual : footprint
  const fallback = tree ? footprint : visual
  const height = integer(volume.heightMm) ?? defaultPropHeights[category] ?? 650
  const width = integer(planar.width) || integer(fallback.width) || (tree ? 2800 : 600)
  const depth = integer(planar.height) || integer(fallback.height) || (tree ? 2800 : 600)
  const scalePpm = integer(raw.scalePpm)
  const support = record(raw.supportRef)
  return {
    id, floorId, name: text(raw.name) ?? text(definition.name) ?? id, category,
    positionMm: requiredPoint(raw.positionMm, id), elevationMm, rotationDeg: finite(raw.rotationDeg) ?? 0,
    sizeMm: { width, depth, height }, scale: scalePpm === undefined ? undefined : scalePpm / 1_000_000,
    layer: field(raw.renderLayer ?? definition.defaultRenderLayer, ['ground', 'object', 'canopy']) ?? (tree ? 'canopy' : 'object'),
    visibility: visibility(raw.visibility), roomId: text(raw.roomId) ?? (support.kind === 'room' ? text(support.id) : undefined),
    isDecoration: isDecoration || undefined, volumeKind, textureAssetId,
    sideTextureAssetId: text(volume.sideAssetId), modelAssetId: text(raw.modelAssetId),
    glow: toGlow(appearance.glow), tint: appearance.tint === null ? null : text(appearance.tint),
  }
}

function environmentFor(scene: JsonObject, style: WallStyleKind, visual: JsonObject): EnvironmentV2 {
  const lighting = record(visual.environment)
  return {
    timeOfDay: style === 'ruins-stone' ? 'night' : style === 'timber-cabin' ? 'noon' : 'dusk',
    weather: 'clear',
    artStyle2D: field(record(scene.artStyle).active, ['original', 'handDrawn', 'tea', 'lineArt']) ?? 'original',
    sunAzimuthDeg: finite(lighting.lightDirectionDeg) ?? 135,
    sunElevationDeg: finite(record(lighting.directionalLight).elevationDeg) ?? (style === 'ruins-stone' ? -20 : style === 'timber-cabin' ? 55 : 12),
  }
}

function assetsFor(assets: Collection, resources: ReadonlyMap<string, InspectedAssetResource>): Record<Id, EmbeddedAssetV2> {
  const converted: EmbeddedAssetV2[] = []
  for (const [id, raw] of assets) {
    const resource = resources.get(text(raw.sha256) ?? '') ?? resources.get(id)
    const mimeType = field(raw.mimeType ?? resource?.mimeType, ['image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary'])
    if (!mimeType) continue
    if (resource && resource.mimeType !== mimeType) throw new Error(`Asset MIME type mismatch: ${id}`)
    const pixelWidth = integer(raw.pixelWidth)
    const pixelHeight = integer(raw.pixelHeight)
    if ((pixelWidth !== undefined && resource?.pixelWidth !== undefined && pixelWidth !== resource.pixelWidth)
      || (pixelHeight !== undefined && resource?.pixelHeight !== undefined && pixelHeight !== resource.pixelHeight)) {
      throw new Error(`Asset pixel dimensions mismatch: ${id}`)
    }
    converted.push({ id, mimeType, dataUrl: record(raw.origin).canEmbed === false ? undefined : resource?.dataUrl,
      pixelWidth: pixelWidth ?? resource?.pixelWidth, pixelHeight: pixelHeight ?? resource?.pixelHeight })
  }
  return Object.fromEntries(converted.map(asset => [asset.id, asset]))
}

type AnchorTarget = { positionMm: PointMm; floorId: Id; visibility: Visibility }

function notesFor(
  scene: JsonObject, firstFloorId: Id, targets: Map<string, AnchorTarget>,
  remember: (kind: string, id: Id, position: PointMm | undefined, floorId: Id, visibility: Visibility) => void,
): NoteV2[] {
  for (const [id, region] of collection(scene.regions)) {
    remember('region', id, center(points(region.boundaryMm ?? region.polygonMm)), text(region.floorId) ?? firstFloorId,
      region.kind === 'manualMask' ? 'gm' : visibility(region.visibility))
  }
  const terrain = collection(scene.terrainAreas)
  for (const [id, edge] of collection(scene.terrainEdges)) {
    const source = record(edge.source)
    const area = terrain.get(text(source.areaId) ?? '')
    const outline: unknown[] = Array.isArray(area?.boundaryMm) ? area.boundaryMm : []
    const index = outline.findIndex(vertex => record(vertex).segmentId === source.segmentId)
    if (index >= 0) remember('terrainEdge', id, center(points([outline[index], outline[(index + 1) % outline.length]])),
      text(edge.floorId) ?? firstFloorId, area?.visibility === 'gm' ? 'gm' : visibility(edge.visibility))
  }
  for (const [id, connection] of collection(scene.terrainConnections)) {
    const from = point(record(connection.from).positionMm)
    const to = point(record(connection.to).positionMm)
    if (from && to) remember('terrainConnection', id, center([from, to]), text(connection.floorId) ?? firstFloorId, visibility(connection.visibility))
  }
  for (const [id, prefab] of collection(scene.prefabInstances)) {
    remember('prefabInstance', id, point(prefab.anchorMm), text(prefab.floorId) ?? firstFloorId, visibility(prefab.visibility))
  }
  for (const [id, group] of collection(scene.scatterGroups)) {
    const member = Object.entries(record(group.members)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([, row]) => record(row)).find(row => text(row.propId) && row.state !== 'detached')
    const target = targets.get(`prop:${text(member?.propId) ?? ''}`)
    if (target) remember('scatterGroup', id, target.positionMm, target.floorId, target.visibility === 'gm' ? 'gm' : visibility(group.visibility))
  }

  const rawNotes = collection(scene.notes)
  const notes = new Map<Id, NoteV2>()
  const resolving = new Set<Id>()
  function resolveNote(id: Id): NoteV2 {
    const existing = notes.get(id)
    if (existing) return existing
    const raw = rawNotes.get(id)
    if (!raw || resolving.has(id)) throw new Error(`Invalid or circular v1 note anchor: ${id}`)
    resolving.add(id)
    const anchor = record(raw.anchor)
    const target = anchor.type !== 'entity' ? undefined : anchor.entityKind === 'note'
      ? resolveNote(text(anchor.entityId) ?? '')
      : targets.get(`${text(anchor.entityKind)}:${text(anchor.entityId)}`)
    const floorId = text(raw.floorId) ?? firstFloorId
    const positionMm = target?.floorId === floorId ? target.positionMm : point(anchor.positionMm ?? raw.positionMm)
    if (!positionMm) throw new Error(`Missing v1 note anchor: ${id}`)
    const note: NoteV2 = {
      id, floorId, positionMm, title: text(raw.title), text: typeof raw.text === 'string' ? raw.text : '',
      kind: field(raw.kind, ['note', 'clue', 'label']) ?? 'note', visibility: target?.visibility === 'gm' ? 'gm' : visibility(raw.visibility),
    }
    resolving.delete(id)
    notes.set(id, note)
    return note
  }
  return [...rawNotes.keys()].map(resolveNote)
}


export function convertV1SceneJsonToWorldV2(
  sceneJson: unknown,
  resourceMap: ReadonlyMap<string, AssetResource> = new Map(),
  options: BridgeOptions = {},
): WorldDocumentV2 {
  assertSafeJsonKeys(sceneJson)
  const envelope = record(sceneJson)
  const scene = record(envelope.doc ?? sceneJson)
  const id = text(scene.sceneId ?? scene.id)
  const rawFloors = collection(scene.floors)
  if (!id || !rawFloors.size || (scene.format !== undefined && scene.format !== 'sceneweave-scene')
    || (scene.schemaVersion !== undefined && scene.schemaVersion !== 1)) throw new Error('Expected a Sceneweave v1 scene document')
  const name = text(scene.title ?? scene.name) ?? id
  const sceneStyle = buildingStyle(label(id, name)) ?? 'tavern-masonry'
  const floors: FloorV2[] = [...rawFloors].map(([id, raw], index) => ({
    id, name: text(raw.name) ?? id, index: integer(raw.index) ?? index, elevationMm: integer(raw.elevationMm) ?? 0,
    boundsMm: bounds(raw.boundsMm) ?? bounds(scene.exportBoundsMm) ?? { x: 0, y: 0, width: 0, height: 0 },
  }))
  const firstFloorId = floors[0].id
  const floorOf = (raw: JsonObject) => text(raw.floorId) ?? firstFloorId
  const materialById = collection(scene.materials)
  const vertices = collection(scene.vertices)
  const roomSources: RoomSource[] = [...collection(scene.rooms)].map(([id, raw]) => {
    const boundary = Array.isArray(raw.boundaryVertexIds) ? raw.boundaryVertexIds.map(value => text(value) ?? '') : []
    if (boundary.length > 1 && boundary[0] === boundary.at(-1)) boundary.pop()
    const polygonMm = boundary.map(vertexId => requiredPoint(vertices.get(vertexId), vertexId))
    const material = surface(materialById, raw.floorStyle, raw.floorMaterialId ?? raw.materialId)
    const purpose = text(raw.purpose) ?? ''
    const room: RoomV2 = {
      id, floorId: floorOf(raw), name: text(raw.name) ?? (purpose || id), purpose, polygonMm,
      elevationMm: integer(raw.groundElevationMm ?? raw.elevationMm) ?? 0, floorMaterial: floorMaterial(material.label),
      floorTextureAssetId: material.textureAssetId, visibility: visibility(raw.visibility),
    }
    return { room, vertices: boundary, materialLabel: material.label }
  })
  const rooms = roomSources.map(({ room }) => room)
  const roomById = new Map(rooms.map(room => [room.id, room]))
  const touchedRooms = roomIdsByEdge(roomSources)
  const openingsByWall = new Map<Id, [Id, JsonObject][]>()
  for (const [id, raw] of collection(scene.openings)) {
    const wallId = text(raw.wallId)
    if (!wallId) throw new Error(`Missing wall for v1 opening: ${id}`)
    const openings = openingsByWall.get(wallId)
    if (openings) openings.push([id, raw])
    else openingsByWall.set(wallId, [[id, raw]])
  }
  const wallSources: WallSource[] = [...collection(scene.walls)].map(([id, raw]) => {
    const startId = text(raw.startVertexId) ?? ''
    const endId = text(raw.endVertexId) ?? ''
    const floorId = floorOf(raw)
    const roomIds = touchedRooms.get(edgeKey(floorId, startId, endId)) ?? []
    const material = surface(materialById, raw.topStyle, raw.materialId)
    const wall: WallV2 = {
      id, floorId, startMm: requiredPoint(vertices.get(startId), startId), endMm: requiredPoint(vertices.get(endId), endId),
      thicknessMm: integer(raw.thicknessMm) ?? 260, heightMm: integer(raw.heightMm) ?? 2500,
      elevationMm: integer(raw.elevationMm) ?? (roomIds.length ? Math.min(...roomIds.map(id => roomById.get(id)!.elevationMm)) : 0),
      style: buildingStyle(material.label) ?? sceneStyle, roomIds, blocksSight: flag(raw.blocksSight, true),
      blocksMovement: flag(raw.blocksMovement, true), openings: [],
    }
    wall.openings = (openingsByWall.get(id) ?? []).map(([openingId, opening]) => openingOnWall(openingId, opening, wall, startId, endId))
    openingsByWall.delete(id)
    return { wall, materialLabel: material.label }
  })
  if (openingsByWall.size) throw new Error(`Unknown v1 wall referenced by an opening: ${openingsByWall.keys().next().value}`)
  const walls = wallSources.map(({ wall }) => wall)
  const buildings = groupBuildings(roomSources, wallSources, name, sceneStyle)

  const terrain = new Map<Id, TerrainSource>()
  for (const [id, raw] of collection(scene.terrainAreas)) {
    const polygonMm = points(raw.boundaryMm ?? raw.polygonMm)
    if (!hasArea(polygonMm)) continue
    const material = surface(materialById, raw.surfaceStyle ?? raw.style, raw.materialId)
    const water = !!raw.waterSurface || /\bwater\b|河水|水面|溪/.test(material.label)
    terrain.set(id, {
      styled: water || !!material.label,
      area: {
        id, floorId: floorOf(raw), kind: water ? 'water' : 'ground', polygonMm,
        elevationMm: integer(raw.groundElevationMm ?? raw.elevationMm) ?? 0,
        priority: integer(raw.coveragePriority ?? raw.priority) ?? 0,
        material: water ? 'water-stream' : groundMaterial(material.label), textureAssetId: material.textureAssetId,
        visibility: visibility(raw.visibility),
      },
    })
  }
  const deckIds = new Set<Id>()
  const bridgeRoadIds = new Set<Id>()
  const rawPaths = collection(scene.paths)
  for (const raw of rawPaths.values()) {
    const bridge = record(record(raw.assembly).bridge)
    const deckId = text(bridge.deckId)
    if (deckId) deckIds.add(deckId)
    for (const link of Object.values(record(bridge.roadLinks))) {
      const pathId = text(record(link).pathId)
      if (pathId) bridgeRoadIds.add(pathId)
    }
  }
  const terrainAreas = [...terrain.values()].flatMap(({ area, styled }) => {
    if (styled) return [area]
    if (deckIds.has(area.id)) return []
    const backgrounds = [...terrain.values()].filter(source => source.styled && source.area.kind === 'ground'
      && source.area.floorId === area.floorId && source.area.elevationMm === area.elevationMm
      && source.area.visibility === area.visibility).map(source => polygon(source.area.polygonMm))
    return backgrounds.length && !polygonClipping.difference(polygon(area.polygonMm), ...backgrounds).length ? [] : [area]
  })
  const paths: PathV2[] = [...rawPaths].map(([id, raw]) => {
    // Paths explicitly linked as approach roads can contain "bridge" in their names.
    const bridge = !!raw.assembly || (!bridgeRoadIds.has(id) && /bridge/i.test(id))
    const floorId = floorOf(raw)
    const centerlineMm = points(raw.centerlineMm)
    const material = surface(materialById, raw.surfaceStyle ?? raw.style, raw.materialId)
    return {
      id, floorId, kind: bridge ? 'bridge' : 'road', centerlineMm, widthMm: integer(raw.widthMm) ?? 1200,
      elevationMm: pathElevation(raw, bridge, centerlineMm, floorId, terrain),
      material: bridge ? 'bridge-timber' : /\b(?:cobbles?|cobblestone|paving|flags?)\b|石板|卵石铺/.test(material.label) ? 'path-cobble' : 'path-gravel',
      visibility: record(record(raw.assembly).bridge).visibility === 'gm' ? 'gm' : visibility(raw.visibility),
    }
  })

  const contacts = new Map<Id, number>()
  for (const raw of collection(scene.attachments).values()) {
    const child = record(raw.child)
    const childId = text(child.id)
    if (child.kind === 'prop' && childId) contacts.set(childId, integer(record(raw.materialized).contactElevationMm) ?? 0)
  }
  const definitions = collection(scene.propDefinitions)
  const props: PropV2[] = []
  for (const [isDecoration, items] of [[false, scene.props], [true, scene.decorations]] as const) {
    for (const [id, raw] of collection(items)) {
      const support = record(raw.supportRef)
      const supportId = text(support.id) ?? ''
      const supportElevation = support.kind === 'room' ? roomById.get(supportId)?.elevationMm
        : support.kind === 'terrainArea' ? terrain.get(supportId)?.area.elevationMm : undefined
      const elevation = contacts.get(id) ?? integer(raw.elevationMm ?? raw.groundElevationMm) ?? supportElevation ?? 0
      const definition = definitions.get(text(record(raw.definitionRef).id) ?? '') ?? {}
      props.push(toProp(id, raw, definition, isDecoration, floorOf(raw), elevation))
    }
  }
  const stoves = props.filter(prop => prop.category === 'stove-masonry')
  for (const building of buildings) {
    if (!building.roof.hasChimney) continue
    const buildingRooms = building.roomIds.map(id => roomById.get(id)!)
    const stove = stoves.find(prop => prop.floorId === building.floorId && buildingRooms.some(room =>
      prop.roomId === room.id || pointInPolygonMm(prop.positionMm, room.polygonMm)))
    if (stove) building.roof.chimneyPositionMm = stove.positionMm
  }


  const targets = new Map<string, AnchorTarget>()
  const remember = (kind: string, id: Id, positionMm: PointMm | undefined, floorId: Id, visibility: Visibility) => {
    if (positionMm) targets.set(`${kind}:${id}`, { positionMm, floorId, visibility })
  }
  const hiddenRoomSources = roomSources.filter(({ room }) => room.visibility === 'gm')
  const hiddenVertexIds = new Set(hiddenRoomSources.flatMap(source => source.vertices))
  const publicVertexIds = new Set(roomSources.filter(({ room }) => room.visibility === 'public').flatMap(source => source.vertices))
  for (const [id, raw] of vertices) {
    const privateVertex = hiddenVertexIds.has(id) && !publicVertexIds.has(id)
    remember('vertex', id, point(raw), floorOf(raw), privateVertex ? 'gm' : visibility(raw.visibility))
  }
  for (const room of rooms) remember('room', room.id, center(room.polygonMm), room.floorId, room.visibility)
  for (const wall of walls) {
    const wallVisibility = wall.roomIds.length && wall.roomIds.every(id => roomById.get(id)?.visibility === 'gm') ? 'gm' : 'public'
    remember('wall', wall.id, center([wall.startMm, wall.endMm]), wall.floorId, wallVisibility)
    const dx = wall.endMm.x - wall.startMm.x
    const dy = wall.endMm.y - wall.startMm.y
    const length = Math.hypot(dx, dy)
    for (const opening of wall.openings) {
      const t = opening.centerOffsetMm / length
      const position = { x: Math.round(wall.startMm.x + dx * t), y: Math.round(wall.startMm.y + dy * t) }
      remember('opening', opening.id, position, wall.floorId, opening.secret && !opening.revealed ? 'gm' : wallVisibility)
    }
  }
  for (const prop of props) {
    const hiddenRoomRef = prop.roomId !== undefined && roomById.get(prop.roomId)?.visibility === 'gm'
    const inHiddenRoom = hiddenRoomSources.some(({ room }) => room.floorId === prop.floorId
      && pointInPolygonMm(prop.positionMm, room.polygonMm))
    remember('prop', prop.id, prop.positionMm, prop.floorId, hiddenRoomRef || inHiddenRoom ? 'gm' : prop.visibility)
  }
  for (const { area } of terrain.values()) remember('terrainArea', area.id, center(area.polygonMm), area.floorId, area.visibility)
  for (const path of paths) remember('path', path.id, center(path.centerlineMm), path.floorId, path.visibility)

  // Persisted visuals wrap the v1 light collection in two base versions.
  const visualRoot = record(scene.visual)
  const visual = record(record(visualRoot.base).base ?? visualRoot.base ?? visualRoot)
  const lights: LightV2[] = [...collection(visualRoot.lights ?? visual.lights)].flatMap(([id, raw]) => {
    if (raw.enabled === false) return []
    const shape = record(raw.shape)
    const source = record(shape.source)
    const roomId = text(raw.roomId ?? shape.roomId ?? (source.kind === 'room' ? source.id : undefined))
    const host = shape.kind === 'window' ? targets.get(`opening:${text(shape.openingId)}`)
      : source.kind === 'room' || source.kind === 'terrainArea' ? targets.get(`${source.kind}:${text(source.id)}`)
        : source.kind === 'path' ? targets.get(`path:${text(source.pathId)}`) : undefined
    const elevationMm = integer(raw.elevationMm) ?? (roomId ? roomById.get(roomId)?.elevationMm : undefined) ?? 0
    return [{ id, floorId: floorOf(raw), roomId, positionMm: requiredPoint(raw.positionMm, id), elevationMm,
      color: text(raw.color) ?? '#ffffff', radiusMm: integer(raw.radiusMm) ?? 1500, intensity: finite(raw.intensity) ?? 1,
      flicker: finite(raw.flicker), visibility: host?.visibility === 'gm' ? 'gm' : visibility(raw.visibility) }]
  })
  const privacyMasks: PrivacyMaskV2[] = [...collection(scene.regions)].flatMap(([id, raw]) => {
    if (raw.kind !== 'manualMask') return []
    const polygonMm = points(raw.boundaryMm ?? raw.polygonMm)
    return hasArea(polygonMm) ? [{ id, floorId: floorOf(raw), polygonMm, preservePublicRooms: flag(raw.preservePublicRooms) }] : []
  })
  const notes = notesFor(scene, firstFloorId, targets, remember)

  return parseWorldBlueprint({
    format: 'sceneweave-world', schemaVersion: 2, id, name, packId: options.packId ?? 'fantasy-medieval',
    environment: environmentFor(scene, sceneStyle, visual), floors, rooms, buildings, walls, terrainAreas,
    paths, props, lights, privacyMasks, notes, assets: assetsFor(collection(scene.assets), resourceMap),
  })
}

const imageEntry = /^(?:assets|resources)\/([a-zA-Z0-9_-]+)\.(png|jpe?g|webp)$/

function imageDataUrl(bytes: Uint8Array, mimeType: string): string {
  const parts: string[] = []
  // A multiple of three permits base64 encoding each chunk without interior padding.
  const chunkSize = 24_576
  for (let start = 0; start < bytes.length; start += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + chunkSize))))
  }
  return `data:${mimeType};base64,${parts.join('')}`
}

export function convertV1ArchiveBytesToWorldV2(
  archiveBytes: Uint8Array,
  options: BridgeOptions & { includeAssetDataUrls?: boolean } = {},
): WorldDocumentV2 {
  if (archiveBytes.length > PACKAGE_LIMITS.compressedBytes) throw new Error('V1 archive exceeds its compressed size limit')
  let expandedSize = 0
  const expectedSizes = new Map<string, number>()
  const entries = unzipSync(archiveBytes, {
    filter({ name, originalSize }) {
      const scene = name === 'scene.json'
      if (!scene && (options.includeAssetDataUrls === false || !imageEntry.test(name))) return false
      if (expectedSizes.has(name)) throw new Error(`Duplicate v1 archive entry: ${name}`)
      expandedSize += originalSize
      if (originalSize < 1 || originalSize > (scene ? PACKAGE_LIMITS.sceneBytes : PACKAGE_LIMITS.imageBytes)
        || expandedSize > PACKAGE_LIMITS.expandedBytes) throw new Error(`V1 archive entry exceeds its size limit: ${name}`)
      expectedSizes.set(name, originalSize)
      return true
    },
  })
  if (!entries['scene.json']) throw new Error('V1 archive is missing scene.json')
  const resources = new Map<string, InspectedAssetResource>()
  for (const [name, bytes] of Object.entries(entries)) {
    if (bytes.length !== expectedSizes.get(name)) throw new Error(`V1 archive entry size mismatch: ${name}`)
    const image = imageEntry.exec(name)
    if (!image) continue
    const [, key, extension] = image
    const header = inspectImageBytes(bytes)
    const expectedMime = extension.startsWith('jp') ? 'image/jpeg' : `image/${extension}`
    if (header.mimeType !== expectedMime || (/^[a-f0-9]{64}$/.test(key) && sha256Bytes(bytes) !== key)) {
      throw new Error(`V1 archive image does not match its filename: ${name}`)
    }
    if (resources.has(key)) throw new Error(`Duplicate v1 archive asset: ${key}`)
    resources.set(key, { mimeType: header.mimeType, dataUrl: imageDataUrl(bytes, header.mimeType),
      pixelWidth: header.width, pixelHeight: header.height })
  }
  const sceneJson: unknown = JSON.parse(strFromU8(entries['scene.json']))
  return convertV1SceneJsonToWorldV2(sceneJson, resources, options)
}
