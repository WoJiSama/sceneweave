import { z } from 'zod'
import {
  ARCHIVE_LIMITS, assertSafeJsonKeys, createBlankWorld, DEFAULT_WALL_HEIGHT_MM, DEFAULT_WALL_STYLE, DEFAULT_WALL_THICKNESS_MM,
  distancePointToSegmentMm, inspectImageBytes, parseWorldBlueprint, wallLengthMm,
} from '@sceneweave/core'
import type { EmbeddedAssetV2, MapLengthUnit, OpeningV2, PointMm, WallV2, WorldDocumentV2 } from '@sceneweave/core'

const mediaId = 'uvtt-map-image'
const maxBase64Length = Math.ceil(ARCHIVE_LIMITS.imageBytes / 3) * 4
const maxUvttBytes = ARCHIVE_LIMITS.sceneBytes + maxBase64Length
const maxSegments = 16000
const maxCoordinate = 100_000
const coordinate = z.number().min(-maxCoordinate).max(maxCoordinate)
const gridPoint = z.object({ x: coordinate, y: coordinate })
const gridLength = z.number().positive().max(maxCoordinate)
const gridSize = z.object({ x: gridLength, y: gridLength })
const polylines = z.array(z.array(gridPoint).min(2).max(maxSegments + 1)).max(maxSegments).default([])
const portal = z.object({
  position: gridPoint,
  bounds: z.tuple([gridPoint, gridPoint]),
  closed: z.boolean().default(true),
  freestanding: z.boolean().default(false),
  kind: z.unknown().optional(),
  type: z.unknown().optional(),
})
const light = z.object({
  position: gridPoint,
  range: z.number().nonnegative().max(maxCoordinate),
  intensity: z.number().nonnegative().max(10000).default(1),
  color: z.string().regex(/^#?(?:[0-9a-f]{6}|[0-9a-f]{8})$/i).default('ffffffff'),
})
const uvtt = z.object({
  format: z.union([z.literal(0.2), z.literal(0.3), z.literal('0.2'), z.literal('0.3')]).optional(),
  resolution: z.object({
    map_origin: gridPoint.default({ x: 0, y: 0 }),
    map_size: gridSize,
    pixels_per_grid: z.number().min(1).max(ARCHIVE_LIMITS.imageSide),
  }),
  line_of_sight: polylines,
  objects_line_of_sight: polylines,
  portals: z.array(portal).max(512).default([]),
  lights: z.array(light).max(2048).default([]),
  image: z.string().max(maxBase64Length + 128).default(''),
})

type UvttDocument = Omit<z.infer<typeof uvtt>, 'image'>
export interface UvttMap extends UvttDocument {
  asset?: EmbeddedAssetV2
}

export interface UvttImportOptions {
  name: string
  gridSizeMm: number
  unit: MapLengthUnit
  colorFormat?: 'argb' | 'rgba'
}

function decodeImage(image: string, resolution: UvttMap['resolution']) {
  if (!image) return undefined
  const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(image)
  const base64 = image.slice(prefix?.[0].length ?? 0).replace(/\s/g, '')
  if (!base64.length || base64.length > maxBase64Length || base64.length % 4
    || !/^[a-z0-9+/]+={0,2}$/i.test(base64)) throw new Error('UVTT 内嵌图像不是有效的 Base64 位图。')
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const length = base64.length / 4 * 3 - padding
  if (length > ARCHIVE_LIMITS.imageBytes) throw new Error('UVTT 底图超过 20 MiB。')
  const bytes = new Uint8Array(length)
  let written = 0
  for (let offset = 0; offset < base64.length; offset += 16384) {
    const chunk = atob(base64.slice(offset, offset + 16384))
    for (let i = 0; i < chunk.length; i++) bytes[written++] = chunk.charCodeAt(i)
  }
  const { mimeType, width, height } = inspectImageBytes(bytes, false)
  const { map_size, pixels_per_grid } = resolution
  if ((prefix && prefix[1].toLowerCase() !== mimeType)
    || Math.abs(width - map_size.x * pixels_per_grid) > 1 || Math.abs(height - map_size.y * pixels_per_grid) > 1) {
    throw new Error('UVTT 底图的格式或像素尺寸与文件中的地图格数不符。')
  }
  const asset: EmbeddedAssetV2 = {
    id: mediaId, mimeType, pixelWidth: width, pixelHeight: height, dataUrl: `data:${mimeType};base64,${base64}`,
  }
  return { asset, bytes }
}

function readUvttJson(json: string) {
  if (!json.length || json.length > maxUvttBytes) throw new Error('UVTT 文件为空或超过导入上限。')
  let raw: unknown
  try {
    raw = JSON.parse(json.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('UVTT 文件必须包含有效的 JSON。')
  }
  assertSafeJsonKeys(raw)
  const parsed = uvtt.safeParse(raw)
  if (!parsed.success) throw new Error('UVTT 格式、坐标或元素数量无效。')
  const { image, ...data } = parsed.data
  const lines = [...data.line_of_sight, ...data.objects_line_of_sight]
  if (lines.reduce((count, line) => count + line.length - 1, 0) > maxSegments) {
    throw new Error('UVTT 遮挡线数量超过导入上限。')
  }
  const decoded = decodeImage(image, data.resolution)
  return { source: { ...data, asset: decoded?.asset }, bytes: decoded?.bytes }
}

export function parseUvttMap(json: string): UvttMap {
  return readUvttJson(json).source
}

export async function readUvttMap(file: File): Promise<UvttMap> {
  if (!file.size || file.size > maxUvttBytes) throw new Error('UVTT 文件为空或超过导入上限。')
  const { source, bytes } = readUvttJson(await file.text())
  if (bytes && source.asset) {
    try {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: source.asset.mimeType }))
      bitmap.close()
    } catch {
      throw new Error('无法解码 UVTT 内嵌底图。')
    }
  }
  return source
}

type Segment = Pick<WallV2, 'startMm' | 'endMm'>
type PortalSpan = { wire: z.infer<typeof portal>; startMm: PointMm; endMm: PointMm; centerMm: PointMm; hidden?: boolean }
interface WallSpan extends Segment {
  portals: PortalSpan[]
  solid: boolean
}

function toSegments(lines: UvttMap['line_of_sight'], convert: (p: PointMm) => PointMm): WallSpan[] {
  const spans: WallSpan[] = []
  for (const line of lines) {
    const points = line.map(convert)
    for (let i = 1; i < points.length; i++) {
      const startMm = points[i - 1], endMm = points[i]
      if (startMm.x !== endMm.x || startMm.y !== endMm.y) spans.push({ startMm, endMm, portals: [], solid: true })
    }
  }
  return spans
}

function attachPortal(spans: WallSpan[], portal: PortalSpan) {
  const { startMm, endMm } = portal
  const length = wallLengthMm(portal)
  if (length < 1) throw new Error('UVTT 门窗边界重合。')
  const ux = (endMm.x - startMm.x) / length, uy = (endMm.y - startMm.y) / length
  const along = ({ x, y }: PointMm) => (x - startMm.x) * ux + (y - startMm.y) * uy
  const onLine = ({ x, y }: PointMm) => Math.abs((y - startMm.y) * ux - (x - startMm.x) * uy) <= 2
  if (!onLine(portal.centerMm) || Math.abs(along(portal.centerMm) - length / 2) > 2) {
    throw new Error('UVTT 门窗位置与其边界不匹配。')
  }
  // Match the exported wall fragments on either side of a portal's gap.
  let left: { index: number; point: PointMm; offset: number } | undefined
  let right: typeof left
  if (!portal.wire.freestanding) {
    for (let index = 0; index < spans.length; index++) {
      const span = spans[index]
      if (!span.solid || !onLine(span.startMm) || !onLine(span.endMm)) continue
      const offsets = [along(span.startMm), along(span.endMm)]
      const [a, b] = offsets[0] < offsets[1] ? [span.startMm, span.endMm] : [span.endMm, span.startMm]
      const min = Math.min(...offsets), max = Math.max(...offsets)
      if (min <= 2 && max >= length - 2) {
        // An entry over a full opaque line may be a hidden opening in a GM export.
        span.portals.push({ ...portal, hidden: true })
        return
      }
      if (min < -2 && Math.abs(max) <= 2 && (!left || min < left.offset)) left = { index, point: a, offset: min }
      if (max > length + 2 && Math.abs(min - length) <= 2 && (!right || max > right.offset)) {
        right = { index, point: b, offset: max }
      }
    }
  }
  const flank = (point: PointMm, side: number): PointMm => ({
    x: Math.round(point.x + ux * side * 60), y: Math.round(point.y + uy * side * 60),
  })
  const merged = {
    startMm: left?.point ?? flank(startMm, -1),
    endMm: right?.point ?? flank(endMm, 1),
    portals: [...(left ? spans[left.index].portals : []), portal, ...(right ? spans[right.index].portals : [])],
    solid: Boolean(left || right),
  }
  const old = [left?.index, right?.index].filter((index): index is number => index !== undefined)
  for (const index of old.sort((a, b) => b - a)) spans.splice(index, 1)
  spans.push(merged)
}

function toOpening(portal: PortalSpan, wall: WallV2, index: number): OpeningV2 {
  const project = (point: PointMm) => distancePointToSegmentMm(point, wall.startMm, wall.endMm)
  const { distMm, offsetMm } = project(portal.centerMm)
  const usableWidth = Math.abs(project(portal.endMm).offsetMm - project(portal.startMm).offsetMm)
  const maximumWidth = Math.floor(2 * Math.min(offsetMm, wallLengthMm(wall) - offsetMm))
  const widthMm = Math.min(Math.round(usableWidth), maximumWidth)
  if (distMm > 3 || widthMm <= 0) throw new Error('UVTT 门窗位置与其边界不匹配。')
  const kind = portal.wire.kind === 'window' || (portal.wire.kind !== 'door' && portal.wire.type === 'window') ? 'window' : 'door'
  return {
    id: `${wall.id}-opening-${index + 1}`, wallId: wall.id, kind, centerOffsetMm: offsetMm, widthMm,
    sillMm: kind === 'window' ? 900 : 0, heightMm: kind === 'window' ? 1200 : 2000,
    state: portal.wire.closed ? 'closed' : 'open',
    locked: false, secret: portal.hidden === true, revealed: false,
  }
}

function lightColor(color: string, order: UvttImportOptions['colorFormat']): string {
  const raw = color.replace(/^#/, '').toLowerCase()
  return `#${raw.length === 8 && order !== 'rgba' ? raw.slice(2) : raw.slice(0, 6)}`
}

export function buildWorldFromUvtt(source: UvttMap, options: UvttImportOptions): WorldDocumentV2 {
  const { gridSizeMm, unit, name, colorFormat } = options
  if (!Number.isSafeInteger(gridSizeMm) || gridSizeMm < 1 || gridSizeMm > 100_000) {
    throw new Error('每格长度需在 1 毫米与 100 米之间。')
  }
  const convert = ({ x, y }: PointMm): PointMm => ({
    x: Math.round(x * gridSizeMm) + 0, y: Math.round(y * gridSizeMm) + 0,
  })
  const { map_origin, map_size } = source.resolution
  const topLeft = convert(map_origin)
  const bottomRight = convert({ x: map_origin.x + map_size.x, y: map_origin.y + map_size.y })
  const boundsMm = { ...topLeft, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y }
  const doc = createBlankWorld({
    name, theme: 'indoor', widthMm: boundsMm.width, heightMm: boundsMm.height,
    grid: { kind: 'square', originMm: { x: 0, y: 0 }, sizeMm: gridSizeMm, unit },
  })
  const floorId = doc.floors[0].id
  doc.floors[0] = { ...doc.floors[0], boundsMm }
  doc.terrainAreas = []
  if (source.asset) {
    doc.assets[mediaId] = source.asset
    doc.floors[0].underlay = { assetId: mediaId, boundsMm, locked: true, opacity: 1, visibility: 'gm' }
  }
  const walls = toSegments(source.line_of_sight, convert)
  for (const wire of source.portals) {
    attachPortal(walls, { wire, startMm: convert(wire.bounds[0]), endMm: convert(wire.bounds[1]), centerMm: convert(wire.position) })
  }
  const objectSegments = toSegments(source.objects_line_of_sight, convert)
  const objectLayer = 'uvtt-object-lines'
  if (objectSegments.length) doc.layers = [{ id: objectLayer, name: '物件遮挡', order: 0, visible: true, locked: false }]
  doc.walls = [...walls, ...objectSegments].map(({ portals, solid, ...segment }, i) => {
    const isObject = i >= walls.length
    const wall: WallV2 = {
      ...segment, id: `uvtt-wall-${i + 1}`, floorId,
      ...(isObject && { layerId: objectLayer }),
      style: DEFAULT_WALL_STYLE, thicknessMm: isObject ? 40 : DEFAULT_WALL_THICKNESS_MM,
      heightMm: DEFAULT_WALL_HEIGHT_MM, elevationMm: 0, blocksSight: solid, blocksMovement: solid && !isObject,
      roomIds: [], openings: [],
    }
    wall.openings = portals.map((portal, index) => toOpening(portal, wall, index))
    return wall
  })
  doc.lights = source.lights.map((light, i) => ({
    id: `uvtt-light-${i + 1}`, floorId, positionMm: convert(light.position), elevationMm: 0,
    radiusMm: Math.round(light.range * gridSizeMm), intensity: light.intensity, color: lightColor(light.color, colorFormat),
    visibility: 'public',
  }))
  return parseWorldBlueprint(doc)
}
