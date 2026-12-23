import type {
  EnclosureShapeV2, EnclosureV2, FloorV2, Id, PointMm, TerrainExcavationV2, WorldDocumentV2, WorldViewV2,
} from '@sceneweave/core'

export const spatialSections = {
  floor: '楼层与地表', escarpment: '立体崖壁', excavation: '凿岩掏洞', enclosure: '透明围护', ocean: '海平面', sky: '天空与远景', camera: '故事机位',
} as const

export interface SpatialTool {
  section: keyof typeof spatialSections
  id?: Id
  hostId?: Id
  station?: number
  drawing?: 'cut' | 'tunnel' | 'cliff' | EnclosureShapeV2['kind'] | 'geodesic'
  points?: PointMm[]
}

export type SpatialObject = EnclosureV2 | TerrainExcavationV2
export type SpatialAction = <T>(action: () => T) => T | null
export type Handle = 'move' | 'width' | 'length' | 'height' | number

export function possibleHosts(doc: WorldDocumentV2, floor: FloorV2) {
  return doc.floors.filter(f => f.terrainDomain !== 'none' && (floor.visibility === 'gm' || f.visibility !== 'gm'))
}

export function selectedSpace(view: WorldViewV2, tool: SpatialTool) {
  const candidates = tool.section === 'enclosure' ? view.enclosures : tool.section === 'excavation' ? view.excavations : []
  return candidates?.find(obj => obj.floorId === view.floor.id && obj.id === tool.id)
}

export function objectBase(item: SpatialObject) {
  if ('shape' in item) return { center: item.centerMm, base: item.baseElevationMm, height: item.shape.heightMm }
  const polygon = item.polygonMm
  const center = {
    x: Math.round(polygon.reduce((n, p) => n + p.x, 0) / polygon.length),
    y: Math.round(polygon.reduce((n, p) => n + p.y, 0) / polygon.length),
  }
  return { center, base: item.bottomElevationMm, height: item.clearHeightMm }
}

export function enclosureDimensions(shape: EnclosureShapeV2) {
  return shape.kind === 'dome' ? [shape.radiusMm, shape.radiusMm] :
    [shape.widthMm / 2, (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2]
}

export function enclosureShape(kind: EnclosureShapeV2['kind'], halfWidth: number, halfLength: number, heightMm: number): EnclosureShapeV2 {
  const resize = (n: number, max: number) => Math.max(500, Math.min(max, Math.round(n)))
  const widthMm = resize(halfWidth * 2, 120_000)
  if (kind === 'dome') return { kind, radiusMm: resize(halfWidth, 60_000), heightMm }
  if (kind === 'vault') return { kind, widthMm, lengthMm: resize(halfLength * 2, 120_000), heightMm }
  return { kind, widthMm, depthMm: resize(halfLength * 2, 120_000), heightMm }
}

export function localPoint(item: EnclosureV2, x: number, y: number) {
  const angle = item.rotationDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  return { x: item.centerMm.x + c * x - s * y, y: item.centerMm.y + s * x + c * y }
}

/** Preview only. The original geometry is retained until the pointer is released. */
export function dragSpace(item: SpatialObject, handle: Handle, delta: PointMm, vertical: number): SpatialObject {
  const move = (p: PointMm) => ({ x: Math.round(p.x + delta.x), y: Math.round(p.y + delta.y) })
  const { height } = objectBase(item)
  if (!('shape' in item)) {
    if (handle === 'height') return { ...item, clearHeightMm: Math.max(250, Math.min(50_000, height + vertical)) }
    if (typeof handle === 'number') return { ...item, polygonMm: item.polygonMm.with(handle, move(item.polygonMm[handle])) }
    return { ...item, polygonMm: item.polygonMm.map(move) }
  }
  if (handle === 'move') return { ...item, centerMm: move(item.centerMm) }
  if (handle === 'height') return { ...item, shape: { ...item.shape, heightMm: Math.max(500, Math.min(60_000, height + vertical)) } }
  const angle = item.rotationDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  const [u, v] = enclosureDimensions(item.shape)
  return { ...item, shape: enclosureShape(item.shape.kind,
    handle === 'width' ? u + delta.x * c + delta.y * s : u,
    handle === 'length' ? v + delta.y * c - delta.x * s : v, height) }
}

/** A horizontal opening extends into the rock from a picked cliff face. */
export function tunnelRing(p: PointMm, normal: PointMm, width = 4000, depth = 8000) {
  const length = Math.hypot(normal.x, normal.y)
  const x = length < .05 ? 0 : normal.x / length, y = length < .05 ? 1 : normal.y / length
  return [[-1, 1000], [1, 1000], [1, -depth], [-1, -depth]].map(([side, distance]) => ({
    x: Math.round(p.x + x * distance - side * width * y / 2), y: Math.round(p.y + y * distance + side * width * x / 2),
  }))
}
