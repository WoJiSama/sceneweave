import { pointInPolygonMm, propRotationAxes, type Id, type PointMm, type PropCategory, type PropV2, type WorldViewV2 } from '@sceneweave/core'
import { getPropCatalogItem } from './prop-catalog.js'
import type { PropCatalogItem } from './studio-types.js'

export type FreshProp = Omit<PropV2, 'id' | 'floorId' | 'positionMm'>

export function catalogProp(item: PropCatalogItem): FreshProp {
  return {
    name: item.label, category: item.category, sizeMm: item.defaultSizeMm, layer: item.layer,
    ...(item.moduleKind && { moduleKind: item.moduleKind }),
    elevationMm: 0, rotationDeg: 0, visibility: 'public', glow: item.defaultGlow,
  }
}

function part(category: PropCategory, x = 0, y = 0, rotationDeg = 0) {
  return { ...catalogProp(getPropCatalogItem(category)!), offsetMm: { x, y }, rotationDeg }
}

export const furnitureSets = [
  { label: '长桌双凳', parts: [part('trestle-table'), part('wooden-bench', 0, -800), part('wooden-bench', 0, 800)] },
  { label: '吧台三凳', parts: [part('counter-kitchen'), part('stool', -650, 750), part('stool', 0, 750), part('stool', 650, 750)] },
  { label: '账房桌椅', parts: [part('watch-table'), part('stool', 0, 750)] },
  { label: '库房货堆', parts: [part('crate'), part('barrel', 850, 0), part('open-cask', 425, 800)] },
]
export type FurnitureSet = typeof furnitureSets[number]

export function arrangeFurniture(set: FurnitureSet, center: PointMm, rotationDeg: number) {
  const { cos, sin } = propRotationAxes(rotationDeg)
  return set.parts.map(({ offsetMm: { x, y }, ...part }) => ({
    ...part, rotationDeg: ((part.rotationDeg + rotationDeg) % 360 + 360) % 360,
    positionMm: { x: Math.round(center.x + x * cos - y * sin), y: Math.round(center.y + x * sin + y * cos) },
  }))
}

// A scatter brush may skip individual points. A furniture set must fit as a whole.
export function furnitureForFloor(set: FurnitureSet, view: WorldViewV2, center: PointMm, rotationDeg: number, layerId?: Id,
  elevationMm?: number, packId?: string) {
  const frame = view.boundsMm
  const roomAt = (point: PointMm) => view.rooms.findLast(room => pointInPolygonMm(point, room.polygonMm))
  const anchor = roomAt(center)
  return arrangeFurniture(set, center, rotationDeg).map(part => {
    const { x, y } = part.positionMm
    const { cos, sin } = propRotationAxes(part.rotationDeg)
    const w = (Math.abs(cos) * part.sizeMm.width + Math.abs(sin) * part.sizeMm.depth) / 2
    const h = (Math.abs(sin) * part.sizeMm.width + Math.abs(cos) * part.sizeMm.depth) / 2
    if (x - w < frame.x || y - h < frame.y || x + w > frame.x + frame.width || y + h > frame.y + frame.height) {
      throw new Error('整套家具超出地图范围，请向内移动后再放置。')
    }
    if (roomAt(part.positionMm)?.id !== anchor?.id) throw new Error('这套家具跨过了房间边界，请调整位置或旋转后再放置。')
    return { ...part, ...(packId === undefined ? {} : { packId }), floorId: view.floor.id, layerId, roomId: anchor?.id,
      elevationMm: elevationMm ?? anchor?.elevationMm ?? view.floor.elevationMm, visibility: anchor?.visibility ?? part.visibility }
  })
}
