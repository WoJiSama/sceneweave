import { z } from 'zod'
import { openingEndpoints } from '../geometry/geometry.js'
import type { Issue, PointMm, SceneDocument } from '../model/scene.js'
import { id, point, positive } from '../validation/primitives.js'
import { floorContainsPoint } from './links.js'

export { INITIAL_MAP_CELLS, MAP_EXPANSION_CELLS } from './map-constants.js'

export const mapNameSchema = z.string().trim().min(1).max(80)
export const mapGridSchema = z.object({
  sizeMm: positive, visible: z.boolean(),
  scale: z.object({ distancePerCell: z.number().finite().positive().max(1_000_000), unit: z.enum(['m', 'ft', 'nmi']) }).strict().optional(),
}).strict()
export const mapAnchorSchema = z.object({ kind: z.enum(['prop', 'opening', 'stairs']), id }).strict()
export const mapEndpointSchema = z.object({
  floorId: id, pointMm: point, anchor: mapAnchorSchema.optional(),
}).strict()
export const mapLinkSchema = z.object({
  id, name: mapNameSchema, from: mapEndpointSchema, to: mapEndpointSchema, direction: z.enum(['both', 'forward']),
}).strict()
export const mapLevelSchema = z.object({ floorId: id, offsetMm: point }).strict()
export const mapPlaceSchema = z.object({
  id, name: mapNameSchema, levels: z.array(mapLevelSchema).min(1).max(64),
}).strict()
export const mapRouteSchema = z.object({ id, name: mapNameSchema, fromFloorId: id, toFloorId: id, direction: z.enum(['both', 'forward']) }).strict()
const mapBasisLevelSchema = mapLevelSchema.extend({ sourceFloorId: id, digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const mapBasisVersionSchema = z.object({
  id, levels: z.array(mapBasisLevelSchema).min(1).max(64), links: z.array(mapLinkSchema).max(256),
}).strict()
const mapBasisSchema = z.object({
  id, name: mapNameSchema, sourcePlaceId: id, versions: z.array(mapBasisVersionSchema).min(1).max(32),
}).strict()
const mapInstanceSchema = z.object({
  id, name: mapNameSchema, basisId: id, versionId: id, arrivalLevel: id,
  departure: mapEndpointSchema.optional(),
  levels: z.record(id, z.object({ floorId: id, basisFloorId: id, baselineDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict()).optional(),
}).strict()
export const mapLayoutSchema = z.object({
  entryFloorId: id.optional(),
  places: z.record(id, mapPlaceSchema),
  links: z.record(id, mapLinkSchema),
  draftRoutes: z.record(id, mapRouteSchema),
  bases: z.record(id, mapBasisSchema).optional(),
  instances: z.record(id, mapInstanceSchema).optional(),
}).strict()

export type MapGrid = z.infer<typeof mapGridSchema>
export type MapEndpoint = z.infer<typeof mapEndpointSchema>
export type MapLink = z.infer<typeof mapLinkSchema>
export type MapPlace = z.infer<typeof mapPlaceSchema>
export type MapLayout = z.infer<typeof mapLayoutSchema>
export type MapBasis = z.infer<typeof mapBasisSchema>
export type MapBasisVersion = z.infer<typeof mapBasisVersionSchema>
export type MapInstance = z.infer<typeof mapInstanceSchema>
export type MapSide = 'top' | 'right' | 'bottom' | 'left'

export function mapGrid(scene: SceneDocument, floorId: string): MapGrid {
  return scene.floors[floorId]?.mapGrid ?? { sizeMm: scene.units.gridSizeMm, visible: scene.units.gridVisible }
}

export function owningMapPlace(scene: SceneDocument, floorId: string): MapPlace | undefined {
  return Object.values(scene.mapLayout?.places ?? {}).find(place => place.levels.some(level => level.floorId === floorId))
}

export function mapBasisFloors(scene: Pick<SceneDocument, 'mapLayout'>): Set<string> {
  return new Set(Object.values(scene.mapLayout?.bases ?? {}).flatMap(basis => basis.versions.flatMap(version => version.levels.map(level => level.floorId))))
}

export function visibleMapFloors(scene: SceneDocument) {
  const published = mapBasisFloors(scene)
  return Object.values(scene.floors).filter(floor => !published.has(floor.id))
}

export function instanceBasisVersion(scene: SceneDocument, instance: MapInstance): MapBasisVersion | undefined {
  const bases = scene.mapLayout?.bases
  return bases && Object.hasOwn(bases, instance.basisId) ? bases[instance.basisId].versions.find(version => version.id === instance.versionId) : undefined
}

export function mapEndpointPosition(scene: SceneDocument, endpoint: MapEndpoint): PointMm | undefined {
  const { anchor, floorId } = endpoint
  if (!anchor) return endpoint.pointMm
  if (anchor.kind === 'prop') {
    const prop = Object.hasOwn(scene.props, anchor.id) ? scene.props[anchor.id] : undefined
    return prop?.floorId === floorId ? prop.positionMm : undefined
  }
  if (anchor.kind === 'stairs') {
    const stair = Object.hasOwn(scene.terrainConnections, anchor.id) ? scene.terrainConnections[anchor.id] : undefined
    return stair?.floorId === floorId && stair.kind === 'stairs' ? stair.from.positionMm : undefined
  }
  const opening = Object.hasOwn(scene.openings, anchor.id) ? scene.openings[anchor.id] : undefined
  if (opening?.floorId !== floorId || opening.kind !== 'door') return undefined
  try {
    const [a, b] = openingEndpoints(scene, opening)
    return { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
  } catch { return undefined }
}

export function mapEndpointAt(scene: SceneDocument, floorId: string, position: PointMm, hitIds: readonly string[]): MapEndpoint {
  for (const id of hitIds) {
    const kind = scene.openings[id]?.kind === 'door' ? 'opening' : scene.props[id] ? 'prop'
      : scene.terrainConnections[id]?.kind === 'stairs' ? 'stairs' : undefined
    if (!kind) continue
    const endpoint: MapEndpoint = { floorId, pointMm: position, anchor: { kind, id } }
    const pointMm = mapEndpointPosition(scene, endpoint)
    if (pointMm) return { ...endpoint, pointMm }
  }
  return { floorId, pointMm: { x: Math.round(position.x), y: Math.round(position.y) } }
}

export function validateMapLayout(scene: SceneDocument): Issue[] {
  const layout = scene.mapLayout
  if (!layout) return []
  const issues: Issue[] = []
  const warn = (message: string, entityId?: string) => issues.push({ code: 'MAP_LAYOUT', message, entityId })
  const places = Object.entries(layout.places), links = Object.entries(layout.links), drafts = Object.entries(layout.draftRoutes)
  const bases = Object.entries(layout.bases ?? {}), instances = Object.entries(layout.instances ?? {})
  if (scene.mapMode !== 'scene') warn('复合地图须使用场景工程。')
  if (places.length > 64 || links.length + drafts.length > 256 || bases.length > 32 || instances.length > 64) warn('复合地图超出地点或连接容量。')
  const basisFloorIds = mapBasisFloors(scene)
  if (layout.entryFloorId && (!Object.hasOwn(scene.floors, layout.entryFloorId) || basisFloorIds.has(layout.entryFloorId))) warn('工程的起始图须为现存的可编辑平面图。')
  for (const floor of Object.values(scene.floors)) {
    if (basisFloorIds.has(floor.id) && (floor.underlayFloorId || floor.links?.length)
      || floor.underlayFloorId && basisFloorIds.has(floor.underlayFloorId) || floor.links?.some(link => basisFloorIds.has(link.targetFloorId))) {
      warn('已发布的基准层只能通过地点实例使用。', floor.id)
    }
  }
  const placed = new Set<string>()
  for (const [key, place] of places) {
    if (key !== place.id) warn('地点的键与身份不一致。', key)
    for (const { floorId } of place.levels) {
      if (!Object.hasOwn(scene.floors, floorId) || basisFloorIds.has(floorId) || placed.has(floorId)) warn('一张现存平面图只能编入一个地点一次。', key)
      placed.add(floorId)
    }
  }
  const checkEndpoint = (endpoint: MapEndpoint, owner: string) => {
    const floor = Object.hasOwn(scene.floors, endpoint.floorId) ? scene.floors[endpoint.floorId] : undefined
    const position = mapEndpointPosition(scene, endpoint)
    if (!floor || !position || !floorContainsPoint(floor, position)) {
      warn('入口须绑定本图对象或图内的落点。', owner)
    }
  }
  for (const [key, link] of links) {
    if (key !== link.id || link.from.floorId === link.to.floorId) warn('连接须有固定身份及两张不同的平面图。', key)
    for (const endpoint of [link.from, link.to]) {
      if (basisFloorIds.has(endpoint.floorId)) warn('地点连接须使用可编辑的地图实例。', key)
      checkEndpoint(endpoint, key)
    }
  }
  for (const [key, route] of drafts) {
    if (key !== route.id || Object.hasOwn(layout.links, key) || route.fromFloorId === route.toFloorId
      || basisFloorIds.has(route.fromFloorId) || basisFloorIds.has(route.toFloorId)
      || !Object.hasOwn(scene.floors, route.fromFloorId) || !Object.hasOwn(scene.floors, route.toFloorId)) warn('路线草稿须有独立身份及两张不同的平面图。', key)
  }
  for (const [key, basis] of bases) {
    if (key !== basis.id || !Object.hasOwn(layout.places, basis.sourcePlaceId) || new Set(basis.versions.map(row => row.id)).size !== basis.versions.length) {
      warn('基准须有有效的制图地点和独立版本。', key)
    }
    for (const version of basis.versions) {
      const floors = new Set(version.levels.map(level => level.floorId))
      if (floors.size !== version.levels.length || new Set(version.levels.map(level => level.sourceFloorId)).size !== floors.size
        || version.levels.some(level => !Object.hasOwn(scene.floors, level.floorId) || level.floorId === level.sourceFloorId || placed.has(level.floorId))) {
        warn('基准版本中的平面图或楼层身份无效。', version.id)
      }
      if (new Set(version.links.map(link => link.id)).size !== version.links.length) warn('基准内部连接的身份须唯一。', version.id)
      for (const link of version.links) {
        if (link.from.floorId === link.to.floorId || !floors.has(link.from.floorId) || !floors.has(link.to.floorId))
          warn('基准只保存它的内部楼层连接。', version.id)
        checkEndpoint(link.from, link.id); checkEndpoint(link.to, link.id)
      }
    }
  }
  for (const [key, instance] of instances) {
    const version = instanceBasisVersion(scene, instance)
    if (key !== instance.id || !version?.levels.some(level => level.sourceFloorId === instance.arrivalLevel)) warn('地点实例须固定基准版本和入口楼层。', key)
    if (instance.departure) {
      if (instance.levels || basisFloorIds.has(instance.departure.floorId)) warn('待打开的入口须来自现有地图。', key)
      checkEndpoint(instance.departure, key)
    }
    const place = layout.places[key]
    if (instance.levels) {
      const levels = Object.entries(instance.levels), ownBasis = layout.bases?.[instance.basisId]
      if (!Object.hasOwn(instance.levels, instance.arrivalLevel) || version?.levels.some(level => !Object.hasOwn(instance.levels!, level.sourceFloorId))
        || new Set(levels.map(([, row]) => row.floorId)).size !== levels.length) {
        warn('实例须保存独立的楼层和有效抵达点。', key)
      }
      for (const [sourceId, layer] of levels) {
        if (!place?.levels.some(level => level.floorId === layer.floorId)
          || !ownBasis?.versions.some(version => version.levels.some(level => level.sourceFloorId === sourceId && level.floorId === layer.basisFloorId))) {
          warn('实例楼层须引用保存的地点和本船基准内容。', key)
        }
      }
    } else if (place) warn('待打开的基准地点与已有地点身份重复。', key)
  }
  return issues
}

export function mapDepartures(scene: SceneDocument, floorId: string) {
  return Object.values(scene.mapLayout?.links ?? {}).flatMap(link => {
    const endpoints = link.from.floorId === floorId ? [link.from, link.to] as const
      : link.direction === 'both' && link.to.floorId === floorId ? [link.to, link.from] as const : null
    if (!endpoints) return []
    const [from, to] = endpoints
    const pointMm = mapEndpointPosition(scene, from), targetMm = mapEndpointPosition(scene, to)
    return pointMm && targetMm ? [{ link, pointMm, anchor: from.anchor, targetFloorId: to.floorId, targetMm }] : []
  })
}

export function removeLostMapLinks(scene: SceneDocument): number {
  const layout = scene.mapLayout
  if (!layout) return 0
  let removed = 0
  for (const link of Object.values(layout.links)) {
    if ([link.from, link.to].some(point => !Object.hasOwn(scene.floors, point.floorId) || point.anchor && !mapEndpointPosition(scene, point))) {
      delete layout.links[link.id]
      removed++
    }
  }
  for (const instance of Object.values(layout.instances ?? {})) if (instance.departure?.anchor && !mapEndpointPosition(scene, instance.departure)) {
    delete instance.departure
    removed++
  }
  return removed
}
