import { strToU8, zipSync, type Zippable } from 'fflate'
import { z } from 'zod'
import { assertSafeJsonKeys, createWorldIdAllocator, DEFAULT_WALL_STYLE, getMapTokenAssetIds, parseWorldBlueprint,
  readBuildingRoomOverrides, retainFloorAssemblies, sha256Bytes, streetPatternAssets,
  type BuildingV2, type OpeningAssetRefV2, type RoomV2, type SurfaceAssetRefV2, type WorldDocumentV2 } from '@sceneweave/core'
import { assertArchiveSize, assetExtensions, dataUrlFromBytes, readBinary, unpackArchive, verifyBinaryBytes } from './archive-io.js'
import {
  parseMapContainerV2, parseMapLinkV2, resolveMapLocation, type MapContainerV2, type MapDirectoryImportV2,
  type MapDirectoryV2, type MapLinkV2, type MapLocationV2, type MapEntranceV2, type createProjectStorage,
} from './project-db.js'

export type MapArchiveScope = { kind: 'map'; mapId: string } | { kind: 'floor'; mapId: string; floorId: string }
  | { kind: 'container'; containerId: string }
export type MapArchivePolicy = 'pending' | 'include' | 'remove'
export type MapArchiveSource = Pick<ReturnType<typeof createProjectStorage>, 'listDirectory' | 'loadProject'>

const manifestName = 'maps.json'
const manifestSchema = z.strictObject({
  format: z.literal('sceneweave-maps'), version: z.literal(1),
  containers: z.array(z.unknown()), links: z.array(z.unknown()),
  maps: z.array(z.strictObject({
    doc: z.record(z.string(), z.unknown()), containerId: z.string().min(1).nullable(),
    media: z.record(z.string(), z.string()),
  })).min(1),
})

/** Select IDs using only the directory. Do not open other map records to create a preview. */
export function selectMapScope(directory: MapDirectoryV2, scope: MapArchiveScope) {
  const containers: MapContainerV2[] = []
  const included = new Set<string>()
  if (scope.kind === 'container') {
    const root = directory.containers.find(node => node.id === scope.containerId)
    if (!root) throw new Error('找不到所选工程或分组。')
    containers.push({ ...root, kind: 'project', parentId: null })
    included.add(root.id)
    const children = new Map<string, MapContainerV2[]>()
    for (const node of directory.containers) {
      if (node.parentId === null) continue
      const siblings = children.get(node.parentId) ?? []
      siblings.push(node)
      children.set(node.parentId, siblings)
    }
    for (const parent of containers) {
      for (const child of children.get(parent.id) ?? []) {
        if (included.has(child.id)) throw new Error('分组层次循环。')
        containers.push(child)
        included.add(child.id)
      }
    }
  }
  const maps = directory.maps.filter(map => map.packId !== 'miniatures' && (scope.kind === 'container'
    ? map.containerId && included.has(map.containerId) : map.id === scope.mapId))
  if (!maps.length) throw new Error('所选范围内没有地图。')
  if (scope.kind === 'floor' && !maps[0].floors.some(floor => floor.id === scope.floorId)) throw new Error('找不到所选楼层。')
  return { maps, containers }
}

/** A single exported floor has no source or successor for its building storey sections. */
function detachStoreySections(doc: WorldDocumentV2, original = doc): WorldDocumentV2 {
  if (!doc.rooms.some(room => room.storeySection)) return doc
  const allocate = createWorldIdAllocator(original)
  const rooms = new Map(doc.rooms.map(room => [room.id, room]))
  const known = new Set(doc.buildings.map(building => building.id))
  const members = new Map<string, RoomV2[]>()
  for (const room of doc.rooms) {
    if (!room.buildingId || !known.has(room.buildingId)) continue
    const group = members.get(room.buildingId) ?? []
    group.push(room)
    members.set(room.buildingId, group)
  }

  const independent = new Map<string, BuildingV2>()
  const detach = (room: RoomV2, id: string, source?: BuildingV2): BuildingV2 => {
    const section = room.storeySection!
    const profile = { ...source?.profile, storeys: section.storeys, storeyHeightMm: section.heightMm }
    delete profile.faceOverrides
    delete profile.attachmentOverrides
    delete profile.roomOverrides
    const overrides = readBuildingRoomOverrides(source, room.id)
    const building: BuildingV2 = {
      id, floorId: room.floorId, name: source?.name ?? room.name, roomIds: [room.id],
      wallStyle: room.frontage?.wallStyle ?? source?.wallStyle ?? DEFAULT_WALL_STYLE,
      roof: room.frontage?.roof ?? source?.roof
        ?? { style: 'none', material: 'stone', overhangMm: 0, pitchDeg: 0, ridgeAxis: 'auto' },
      visibility: room.visibility, packId: source?.packId ?? room.packId, facade: source?.facade,
      profile: { ...profile, ...overrides },
    }
    independent.set(room.id, building)
    return building
  }

  const buildings = doc.buildings.flatMap(building => {
    const ids = new Set(building.roomIds)
    const candidates = [...building.roomIds.flatMap(id => rooms.get(id) ?? []),
      ...(members.get(building.id) ?? []).filter(room => !ids.has(room.id))]
      .filter(room => !room.buildingId || !known.has(room.buildingId) || room.buildingId === building.id)
    const detached = candidates.filter(room => room.storeySection)
    if (!detached.length) return [building]
    const remaining = candidates.filter(room => !room.storeySection).map(room => room.id)
    const buildings: BuildingV2[] = []
    if (remaining.length) {
      const profile = building.profile && { ...building.profile }
      if (profile) {
        // Legacy unscoped overrides belong to the first member of the original building.
        if (remaining[0] !== building.roomIds[0]) {
          delete profile.faceOverrides
          delete profile.attachmentOverrides
        }
        const overrides = remaining.flatMap(id => {
          const override = profile.roomOverrides?.[id]
          return override ? [[id, override] as const] : []
        })
        if (overrides.length) profile.roomOverrides = Object.fromEntries(overrides)
        else delete profile.roomOverrides
      }
      buildings.push({ ...building, roomIds: remaining, profile })
    }
    for (const room of detached) {
      if (!independent.has(room.id)) buildings.push(detach(room, buildings.length ? allocate('building') : building.id, building))
    }
    return buildings
  })
  for (const room of doc.rooms) {
    if (room.storeySection && !independent.has(room.id)) buildings.push(detach(room, allocate('building')))
  }

  const owners = new Map(buildings.flatMap(building => building.roomIds.map(id => [id, building.id] as const)))
  const buildingIds = new Set(buildings.map(building => building.id))
  return {
    ...doc, buildings,
    rooms: doc.rooms.map(room => {
      const building = independent.get(room.id)
      if (!building) return room
      const { storeySection, ...detached } = room
      return { ...detached, buildingId: building.id,
        ...(room.frontage && { frontage: { ...room.frontage, storeys: storeySection!.storeys } }) }
    }),
    walls: doc.walls.map(wall => {
      if (!wall.roomIds.some(id => independent.has(id))) return wall
      const ownersOfWall = wall.roomIds.flatMap(id => owners.get(id) ?? [])
      const buildingId = wall.buildingId && ownersOfWall.includes(wall.buildingId) ? wall.buildingId
        : ownersOfWall[0] ?? (wall.buildingId && buildingIds.has(wall.buildingId) ? wall.buildingId : undefined)
      return buildingId === wall.buildingId ? wall : { ...wall, buildingId }
    }),
  }
}

function scopedWorld(world: WorldDocumentV2, floorId?: string) {
  const onFloor = (entity: { floorId: string }) => entity.floorId === floorId
  // Plugin data is map-wide. Do not attach other floors' scripts or references to a detached floor.
  const doc = floorId === undefined ? { ...world } : detachStoreySections(retainFloorAssemblies({
    ...world, floors: world.floors.filter(floor => floor.id === floorId),
    ...(world.regions && { regions: world.regions.filter(onFloor) }),
    ...(world.districts && { districts: world.districts.filter(onFloor) }),
    buildings: world.buildings.filter(onFloor), rooms: world.rooms.filter(onFloor), walls: world.walls.filter(onFloor),
    terrainAreas: world.terrainAreas.filter(onFloor), paths: world.paths.filter(path => onFloor(path) && !path.stairConnection), props: world.props.filter(onFloor),
    lights: world.lights.filter(onFloor), privacyMasks: world.privacyMasks.filter(onFloor), notes: world.notes.filter(onFloor),
    extensions: undefined, extras: undefined,
  }, floorId), world)
  if (!doc.floors.length) throw new Error('所选楼层已被移除。')
  const ids = new Set<string>()
  const use = (id: string | undefined) => { if (id) ids.add(id) }
  const useSurfaceRef = (ref: SurfaceAssetRefV2 | null | undefined) => {
    if (ref?.source === 'embedded') use(ref.assetId)
  }
  const useOpeningRef = (ref: OpeningAssetRefV2 | null | undefined) => {
    if (ref?.source === 'embedded') {
      use(ref.modelAssetId)
      use(ref.textureAssetId)
    }
  }
  // Extension metadata and pose variants may also refer to embedded images or meshes.
  const gather = (value: unknown) => {
    if (typeof value === 'string' && Object.hasOwn(world.assets, value)) use(value)
    else if (value && typeof value === 'object') for (const child of Object.values(value)) gather(child)
  }
  for (const floor of doc.floors) use(floor.underlay?.assetId)
  for (const building of doc.buildings) useSurfaceRef(building.roof.surfaceAssetRef)
  for (const room of doc.rooms) {
    use(room.floorTextureAssetId)
    useSurfaceRef(room.surfaceAssetRef)
    useSurfaceRef(room.frontage?.roof.surfaceAssetRef)
  }
  for (const wall of doc.walls) {
    useSurfaceRef(wall.surfaceAssetRef)
    for (const opening of wall.openings) useOpeningRef(opening.assetRef)
  }
  for (const area of doc.terrainAreas) {
    use(area.textureAssetId)
    useSurfaceRef(area.surfaceAssetRef)
  }
  for (const path of doc.paths) useSurfaceRef(path.surfaceAssetRef)
  for (const prop of doc.props) {
    use(prop.textureAssetId)
    use(prop.sideTextureAssetId)
    use(prop.modelAssetId)
    gather(prop.extras)
    if (prop.token) getMapTokenAssetIds(prop.token).forEach(use)
  }
  gather(doc.extensions)
  for (const district of doc.districts ?? []) if (district.pattern) streetPatternAssets(district.pattern).forEach(use)
  gather(doc.extras)
  doc.assets = Object.fromEntries([...ids].map(id => {
    const asset = Object.hasOwn(world.assets, id) && world.assets[id]
    if (!asset || asset.id !== id || !asset.dataUrl) throw new Error('缺少所引用的内嵌素材。')
    return [id, asset]
  }))
  return doc
}

export async function prepareMapArchive(storage: MapArchiveSource, scope: MapArchiveScope, policy: MapArchivePolicy = 'pending'): Promise<MapDirectoryImportV2> {
  const directory = await storage.listDirectory()
  const { maps: selected, containers } = selectMapScope(directory, scope)
  const ids = new Set(selected.map(map => map.id))
  const primary = (point: MapEntranceV2 | MapLocationV2) => ids.has(point.mapId) && (scope.kind !== 'floor' || point.floorId === scope.floorId)
  const neighbors = new Set<string>()
  if (policy === 'include') {
    for (const { source, target, bidirectional } of directory.links) {
      if (!target) continue
      if (primary(source)) neighbors.add(target.mapId)
      if (bidirectional && primary(target)) neighbors.add(source.mapId)
    }
  }

  const maps: MapDirectoryImportV2['maps'][number][] = []
  const docs = new Map<string, WorldDocumentV2>()
  for (const map of directory.maps) {
    if (map.packId === 'miniatures' || !(ids.has(map.id) || neighbors.has(map.id))) continue
    const world = await storage.loadProject(map.id)
    if (!world) throw new Error('导出期间地图被移除，请重新选择范围。')
    const doc = scopedWorld(world, scope.kind === 'floor' && ids.has(map.id) ? scope.floorId : undefined)
    docs.set(map.id, doc)
    const containerId = scope.kind === 'container' ? ids.has(map.id) ? map.containerId : scope.containerId : null
    maps.push({ doc, containerId })
  }
  const present = (point: MapEntranceV2 | MapLocationV2) => {
    const doc = docs.get(point.mapId)
    return !!doc && !!resolveMapLocation(doc, point)
  }
  const links: MapLinkV2[] = []
  for (const link of directory.links) {
    const sourceInside = present(link.source)
    const targetInside = link.target && present(link.target)
    if (sourceInside && targetInside) links.push(link)
    else if (policy !== 'remove') {
      // Imported links may use destination names in their IDs. Detach that identity too.
      if (sourceInside && primary(link.source)) links.push({ ...link, id: crypto.randomUUID(), target: null })
      else if (link.bidirectional && link.target && targetInside && primary(link.target)) {
        links.push({ ...link, id: crypto.randomUUID(), source: { ...link.target, kind: 'point' }, target: null })
      }
    }
  }
  return { containers, maps, links }
}

export function exportMapArchive(data: MapDirectoryImportV2): Uint8Array {
  const files: Zippable = {}
  const byData = new Map<string, string>()
  let size = 0
  const maps = data.maps.map(({ doc: original, containerId }) => {
    const parsed = parseWorldBlueprint(original)
    const doc = scopedWorld(parsed.floors.length === 1 ? detachStoreySections(parsed) : parsed)
    const media = Object.fromEntries(Object.entries(doc.assets).map(([id, asset]) => {
      const dataUrl = asset.dataUrl!
      let entry = byData.get(dataUrl)
      if (!entry) {
        const bytes = readBinary({ ...asset, dataUrl }, size)
        entry = `assets/${sha256Bytes(bytes)}.${assetExtensions[asset.mimeType]}`
        if (!files[entry]) {
          size += bytes.length
          files[entry] = [bytes, { level: 0 }]
        }
        byData.set(dataUrl, entry)
      }
      delete asset.dataUrl
      return [id, entry]
    }))
    return { doc, containerId, media }
  })
  if (!maps.length) throw new Error('无法交付空地图包。')
  const manifest = strToU8(JSON.stringify({ format: 'sceneweave-maps', version: 1, maps, containers: data.containers, links: data.links }))
  assertArchiveSize(size + manifest.length)
  files[manifestName] = manifest
  return zipSync(files, { level: 3 })
}

function assignIds(records: readonly { id: string }[]) {
  const ids = new Map<string, string>()
  for (const record of records) {
    if (ids.has(record.id)) throw new Error('地图包内含重复标识。')
    ids.set(record.id, crypto.randomUUID())
  }
  return (id: string) => {
    const mapped = ids.get(id)
    if (!mapped) throw new Error('地图包引用了范围外的对象。')
    return mapped
  }
}

export function importMapArchive(bytes: Uint8Array): MapDirectoryImportV2 {
  const entries = unpackArchive(bytes, manifestName)
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entries.get(manifestName)))
  assertSafeJsonKeys(raw)
  const manifest = manifestSchema.parse(raw)
  entries.delete(manifestName)
  const containers = manifest.containers.map(parseMapContainerV2)
  const links = manifest.links.map(parseMapLinkV2)
  const decoded = new Map<string, string>()
  const maps = manifest.maps.map(({ doc: source, containerId, media }) => {
    const doc = parseWorldBlueprint(source)
    if (doc.packId === 'miniatures' || Object.keys(doc.assets).length !== Object.keys(media).length) throw new Error('无效的地图清单。')
    for (const [id, asset] of Object.entries(doc.assets)) {
      const entry = media[id]
      const binary = entries.get(entry)
      if (asset.id !== id || asset.dataUrl !== undefined || !binary) throw new Error('内嵌素材缺失或格式无效。')
      verifyBinaryBytes(asset, binary)
      let dataUrl = decoded.get(entry)
      if (!dataUrl) {
        if (entry !== `assets/${sha256Bytes(binary)}.${assetExtensions[asset.mimeType]}`) throw new Error('素材内容校验失败。')
        dataUrl = dataUrlFromBytes(asset.mimeType, binary)
        decoded.set(entry, dataUrl)
      }
      asset.dataUrl = dataUrl
    }
    const scoped = scopedWorld(doc)
    if (Object.keys(scoped.assets).length !== Object.keys(media).length) throw new Error('地图包中含未引用素材。')
    const detached = scoped.floors.length === 1 ? detachStoreySections(scoped) : scoped
    return { doc: detached === scoped ? scoped : scopedWorld(detached), containerId }
  })
  if (entries.size !== decoded.size) throw new Error('地图包中含未引用文件。')
  const mapId = assignIds(maps.map(item => item.doc))
  const container = assignIds(containers)
  const linkId = assignIds(links)
  const nodes = new Map(containers.map(node => [node.id, node]))
  for (const node of containers) {
    const seen = new Set<string>()
    let current: MapContainerV2 | undefined = node
    while (current?.parentId) {
      if (seen.has(current.id)) throw new Error('循环分组。')
      seen.add(current.id)
      current = nodes.get(current.parentId)
    }
  }
  const worlds = new Map(maps.map(item => [item.doc.id, item.doc]))
  function remap<T extends MapLocationV2 | MapEntranceV2>(endpoint: T): T {
    const doc = worlds.get(endpoint.mapId)
    if (!doc || !resolveMapLocation(doc, endpoint)) throw new Error('地图包入口或落点无效。')
    return { ...endpoint, mapId: mapId(endpoint.mapId) }
  }
  return {
    containers: containers.map(node => node.kind === 'project'
      ? { ...node, id: container(node.id) } : { ...node, id: container(node.id), parentId: container(node.parentId) }),
    maps: maps.map(({ doc, containerId }) => ({
      doc: { ...doc, id: mapId(doc.id), assemblies: doc.assemblies?.map(group => group.source && worlds.has(group.source.mapId)
        ? { ...group, source: { ...group.source, mapId: mapId(group.source.mapId) } } : group) },
      containerId: containerId && container(containerId),
    })),
    links: links.map(link => ({ ...link, id: linkId(link.id), source: remap(link.source), target: link.target && remap(link.target) })),
  }
}
