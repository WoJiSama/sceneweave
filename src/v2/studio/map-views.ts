import { projectEditorView, type DistrictV2, type LayerCollection, type PointMm, type WorldDocumentV2, type WorldViewV2 } from '@sceneweave/core'
import type { CanvasOverlayDrawerV2, HitResult2D } from '@sceneweave/render-canvas2d'

export const mapViews = { standard: '标准', building: '建筑', plan: '区域规划', relief: '地形', lighting: '灯光', access: '通行' }
export const aids = { buildings: '建筑轮廓', zones: '分区边界', names: '分区名称', roads: '路网', lights: '光照范围', objects: '物件占地' }
export type MapView = keyof typeof mapViews
export type Aid = keyof typeof aids
export const presets: Record<MapView, Aid[]> = {
  standard: [], building: ['buildings'], plan: ['zones', 'names', 'roads'], relief: [], lighting: ['lights'], access: ['roads', 'objects'],
}

export const groups = {
  rooms: '房间', walls: '墙与门窗', terrainAreas: '地表与水域', paths: '道路与楼梯',
  props: '物品', lights: '光源', notes: '注记', privacyMasks: '玩家遮罩',
} satisfies Record<LayerCollection, string>
export type LayerGroup = keyof typeof groups
export const hitGroup = {
  room: 'rooms', wall: 'walls', opening: 'walls', terrainArea: 'terrainAreas', path: 'paths',
  prop: 'props', decal: 'props', light: 'lights', note: 'notes', privacyMask: 'privacyMasks',
} as const satisfies Record<HitResult2D['kind'], LayerGroup>

export function filterGroups(view: WorldViewV2, hidden: LayerGroup[]): WorldViewV2 {
  if (!hidden.length || view.audience !== 'gm') return view
  return projectEditorView(view, source => ({ ...source, ...Object.fromEntries(hidden.map(key => [key, []])),
    ...(hidden.includes('props') && source.decals && { decals: [] }),
    ...(hidden.includes('privacyMasks') && source.privacyVolumes && { privacyVolumes: [] }) }))
}

const zoneStyle: Record<DistrictV2['kind'], [color: string, label: string]> = {
  meadow: ['#cef67a', '草地'], forest: ['#43e7ad', '林地'], village: ['#ffb566', '住宅区'],
  water: ['#79ceff', '水域'], farmland: ['#f0cd78', '农田'], plateau: ['#d0b0a6', '悬崖高台'],
}

export function makeGuides(enabled: Aid[], districts: WorldDocumentV2['districts']): CanvasOverlayDrawerV2 | undefined {
  if (!enabled.length) return
  const zones = new Map(districts?.map(zone => [zone.areaId, zone.kind]))
  return ({ ctx, view, worldToScreen, zoomPxPerM }) => {
    if (view.audience !== 'gm') return
    ctx.save()
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    const trace = (points: readonly PointMm[], color: string, fill = true) => {
      ctx.beginPath()
      for (const point of points) {
        const { x, y } = worldToScreen(point)
        ctx.lineTo(x, y)
      }
      if (fill) {
        ctx.closePath()
        ctx.fillStyle = color + '45'
        ctx.fill()
      }
      ctx.strokeStyle = color
      ctx.stroke()
    }
    if (enabled.includes('buildings')) {
      for (const room of view.rooms) trace(room.polygonMm, '#ffe5a9')
      for (const wall of view.walls) trace([wall.startMm, wall.endMm], '#ffbc69', false)
    }
    if (enabled.includes('roads')) for (const path of view.paths) trace(path.centerlineMm, '#fff1ae', false)
    if (enabled.includes('zones') || enabled.includes('names')) for (const area of view.terrainAreas) {
      const kind = zones.get(area.id)
      if (!kind || !area.polygonMm.length) continue
      const [color, label] = zoneStyle[kind]
      if (enabled.includes('zones')) trace(area.polygonMm, color)
      if (enabled.includes('names')) {
        const center = area.polygonMm.reduce((c, p) => ({ x: c.x + p.x / area.polygonMm.length, y: c.y + p.y / area.polygonMm.length }), { x: 0, y: 0 })
        const { x, y } = worldToScreen(center)
        ctx.fillStyle = '#102421ec'
        ctx.font = 'bold 13px sans-serif'
        const width = Math.max(60, ctx.measureText(label).width + 16)
        ctx.fillRect(x - width / 2, y - 12, width, 24)
        ctx.textAlign = 'center'
        ctx.fillStyle = color
        ctx.fillText(label, x, y + 5)
      }
    }
    if (enabled.includes('lights')) for (const light of view.lights) {
      const { x, y } = worldToScreen(light.positionMm)
      ctx.beginPath()
      ctx.arc(x, y, light.radiusMm * zoomPxPerM / 1000, 0, Math.PI * 2)
      ctx.fillStyle = '#ffdb7733'
      ctx.fill()
      ctx.strokeStyle = light.color
      ctx.stroke()
    }
    if (enabled.includes('objects')) for (const prop of view.props) {
      const { x, y } = worldToScreen(prop.positionMm)
      const scale = zoomPxPerM * (prop.scale ?? 1) / 1000
      const w = prop.sizeMm.width * scale, h = prop.sizeMm.depth * scale
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(prop.rotationDeg * Math.PI / 180)
      ctx.strokeStyle = '#ff8e70'
      ctx.strokeRect(-w / 2, -h / 2, w, h)
      ctx.restore()
    }
    ctx.restore()
  }
}
