import { z } from 'zod'
import { effectiveEditLocked } from '../commands/layers.js'
import { resizeCanvasGround } from '../commands/canvas-bounds.js'
import type { SceneDocument } from '../model/scene.js'
import { id, point } from '../validation/primitives.js'
import { cloneJson } from '../validation/json.js'
import { floorContainsPoint } from './links.js'
import { MAP_EXPANSION_CELLS, mapEndpointPosition, mapEndpointSchema, mapGrid, mapGridSchema, mapLinkSchema, mapPlaceSchema, mapRouteSchema, owningMapPlace, validateMapLayout, type MapEndpoint } from './map-layout.js'
import { defaultDisplayFloorId, resolveFloorOutput } from './output.js'

export function initialMapLayout(scene: SceneDocument): import('./map-layout.js').MapLayout {
  const entryFloorId = defaultDisplayFloorId(scene)
  return { ...(entryFloorId ? { entryFloorId } : {}), places: {}, links: {}, draftRoutes: {} }
}

export const mapCommandSchemas = [
  z.object({ type: z.literal('setMapPlace'), place: mapPlaceSchema }).strict(),
  z.object({ type: z.literal('setMapLevelOffset'), floorId: id, offsetMm: point }).strict(),
  z.object({ type: z.literal('alignMapLevels'), moving: mapEndpointSchema, fixed: mapEndpointSchema }).strict(),
  z.object({ type: z.literal('setMapLink'), link: mapLinkSchema }).strict(),
  z.object({ type: z.literal('removeMapLink'), id }).strict(),
  z.object({ type: z.literal('setMapDraftRoute'), route: mapRouteSchema }).strict(),
  z.object({ type: z.literal('setMapGrid'), floorId: id, grid: mapGridSchema }).strict(),
  z.object({ type: z.literal('expandMap'), floorId: id, side: z.enum(['top', 'right', 'bottom', 'left']) }).strict(),
] as const
export type MapCommand = z.infer<typeof mapCommandSchemas[number]>
const kinds = new Set<string>(mapCommandSchemas.map(schema => schema.shape.type.value))
export const isMapCommand = (command: { type: string }): command is MapCommand => kinds.has(command.type)

function requireFloor(scene: SceneDocument, floorId: string) {
  if (!Object.hasOwn(scene.floors, floorId)) throw new Error('平面图已不存在。')
  return scene.floors[floorId]
}

function assertEndpointEditable(scene: SceneDocument, endpoint: MapEndpoint) {
  requireFloor(scene, endpoint.floorId)
  if (endpoint.anchor && effectiveEditLocked(scene, endpoint.anchor.id)) throw new Error('解除或建立连接前，请先解锁入口物件及其图层。')
}

export function expandMapBounds(scene: SceneDocument, floorId: string, side: Extract<MapCommand, { type: 'expandMap' }>['side']) {
  const { boundsMm } = requireFloor(scene, floorId)
  const step = mapGrid(scene, floorId).sizeMm * MAP_EXPANSION_CELLS
  return {
    x: boundsMm.x - (side === 'left' ? step : 0),
    y: boundsMm.y - (side === 'top' ? step : 0),
    width: boundsMm.width + (side === 'left' || side === 'right' ? step : 0),
    height: boundsMm.height + (side === 'top' || side === 'bottom' ? step : 0),
  }
}

export function applyMapCommand(scene: SceneDocument, command: MapCommand): number {
  if (scene.mapMode !== 'scene') throw new Error('复合地图只能在场景工程中编辑。')
  if (command.type === 'setMapGrid') {
    requireFloor(scene, command.floorId).mapGrid = cloneJson(command.grid)
    scene.mapLayout ??= initialMapLayout(scene)
    return 1
  }
  if (command.type === 'expandMap') {
    const floor = requireFloor(scene, command.floorId)
    const beforeOutput = resolveFloorOutput(scene, floor.id).boundsMm
    const fullOutput = ['x', 'y', 'width', 'height'].every(key => beforeOutput[key as keyof typeof beforeOutput] === floor.boundsMm[key as keyof typeof floor.boundsMm])
    const boundsMm = expandMapBounds(scene, floor.id, command.side)
    if (Math.max(boundsMm.width, boundsMm.height) > 200_000 || Math.max(boundsMm.width, boundsMm.height) / Math.min(boundsMm.width, boundsMm.height) > 20) {
      throw new Error('已到当前画布容量上限。可以新建另一张地图并连接。')
    }
    const changedGround = resizeCanvasGround(scene, floor, boundsMm)
    floor.mapGrid ??= mapGrid(scene, floor.id)
    scene.mapLayout ??= initialMapLayout(scene)
    floor.boundsMm = boundsMm
    if (fullOutput && floor.outputBoundsMm) floor.outputBoundsMm = { ...boundsMm }
    else if (fullOutput) scene.exportBoundsMm = { ...boundsMm }
    return changedGround ? 2 : 1
  }
  const layout = cloneJson(scene.mapLayout ?? initialMapLayout(scene))
  let changed = 1
  switch (command.type) {
    case 'setMapPlace':
      layout.places[command.place.id] = cloneJson(command.place)
      changed += command.place.levels.length
      break
    case 'setMapLevelOffset': {
      const place = owningMapPlace(scene, command.floorId)
      const level = place && layout.places[place.id].levels.find(item => item.floorId === command.floorId)
      if (!level) throw new Error('请先把这张平面图加入地点。')
      level.offsetMm = { ...command.offsetMm }
      break
    }
    case 'alignMapLevels': {
      const place = owningMapPlace(scene, command.moving.floorId)
      const levels = place && layout.places[place.id].levels
      const moving = levels?.find(level => level.floorId === command.moving.floorId)
      const fixed = levels?.find(level => level.floorId === command.fixed.floorId)
      if (!moving || !fixed || moving === fixed) throw new Error('请选择同一地点的两个不同楼层。')
      const first = mapEndpointPosition(scene, command.moving), second = mapEndpointPosition(scene, command.fixed)
      if (!first || !second || !floorContainsPoint(requireFloor(scene, moving.floorId), first)
        || !floorContainsPoint(requireFloor(scene, fixed.floorId), second)) throw new Error('请重新选择两层的对齐落点。')
      moving.offsetMm = point.parse({ x: fixed.offsetMm.x + second.x - first.x, y: fixed.offsetMm.y + second.y - first.y })
      break
    }
    case 'setMapDraftRoute':
      layout.draftRoutes[command.route.id] = cloneJson(command.route)
      break
    case 'setMapLink': {
      const before = Object.hasOwn(layout.links, command.link.id) ? layout.links[command.link.id] : undefined
      if (before) for (const endpoint of [before.from, before.to]) assertEndpointEditable(scene, endpoint)
      for (const endpoint of [command.link.from, command.link.to]) assertEndpointEditable(scene, endpoint)
      layout.links[command.link.id] = cloneJson(command.link)
      if (Object.hasOwn(layout.draftRoutes, command.link.id)) { delete layout.draftRoutes[command.link.id]; changed++ }
      break
    }
    case 'removeMapLink': {
      const link = Object.hasOwn(layout.links, command.id) ? layout.links[command.id] : undefined
      if (link) for (const endpoint of [link.from, link.to]) assertEndpointEditable(scene, endpoint)
      if (!link && !Object.hasOwn(layout.draftRoutes, command.id)) throw new Error('连接已不存在。')
      delete layout.links[command.id]
      delete layout.draftRoutes[command.id]
      break
    }
  }
  const issues = validateMapLayout({ ...scene, mapLayout: layout })
  if (issues.length) throw new Error(issues.map(issue => issue.message).join('；'))
  scene.mapLayout = layout
  return changed
}
