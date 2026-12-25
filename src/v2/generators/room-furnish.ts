import {
  getTacticalGrid, getTokenFootprintMm, isSimplePolygonMm, pointInPolygonMm, polygonAreaMm2, propRotationAxes,
  type Id, type LightV2, type PointMm, type PropV2, type RoomV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { FillClearance, propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { at, roundPoint, type RoadFrame } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

export type RoomFurnishPurpose = 'tavern' | 'bedroom' | 'warehouse' | 'workshop'

export const ROOM_FURNISH_PURPOSES = [
  { value: 'tavern', label: '酒馆' },
  { value: 'bedroom', label: '卧室' },
  { value: 'warehouse', label: '仓库' },
  { value: 'workshop', label: '工坊' },
] as const satisfies readonly { value: RoomFurnishPurpose; label: string }[]

export interface RoomFurnishOptions {
  purpose: RoomFurnishPurpose
  seed: number
  includeLights?: boolean
  /** Include unrevealed openings. Defaults to true only for GM rooms. */
  includeSecretOpenings?: boolean
}

export type RoomFurnishResult =
  | { ok: true; props: Omit<PropV2, 'id'>[]; lights: Omit<LightV2, 'id'>[]; summary: string }
  | { ok: false; reason: string }

type Placed = Omit<PropV2, 'id'>
type Size = readonly [width: number, depth: number, height: number]
interface Item {
  category: PropV2['category']
  name: string
  size: Size
  compact?: Size
}

const bar: Item = { category: 'counter-kitchen', name: '吧台', size: [2000, 680, 1020], compact: [1200, 510, 940] }
const table: Item = { category: 'trestle-table', name: '餐桌', size: [1450, 780, 760], compact: [980, 600, 740] }
const bench: Item = { category: 'wooden-bench', name: '餐桌长凳', size: [1180, 370, 460] }
const stool: Item = { category: 'stool', name: '矮凳', size: [400, 400, 450] }
const barrel: Item = { category: 'barrel', name: '酒桶', size: [630, 630, 860] }
const bed: Item = { category: 'bed', name: '床铺', size: [1000, 2000, 750], compact: [740, 1820, 700] }
const desk: Item = { category: 'trestle-table', name: '书桌', size: [1100, 600, 750], compact: [850, 480, 730] }
const crate: Item = { category: 'crate', name: '储物木箱', size: [670, 480, 520], compact: [500, 370, 420] }
const shelf: Item = { category: 'tool-rack', name: '货架', size: [1250, 490, 1780], compact: [900, 380, 1600] }
const sack: Item = { category: 'grain-sack', name: '粮食布袋', size: [520, 460, 490] }
const workbench: Item = { category: 'watch-table', name: '工作台', size: [1580, 760, 840], compact: [1050, 530, 820] }
const tools: Item = { category: 'tool-rack', name: '工具架', size: [1000, 400, 1640] }

const lighting = {
  tavern: { height: 2240, color: '#ffbd75', radiusMm: 3400, intensity: 3.4 },
  bedroom: { height: 1480, color: '#ffdaaa', radiusMm: 2100, intensity: 1.8 },
  warehouse: { height: 2350, color: '#ffe6b8', radiusMm: 3800, intensity: 3 },
  workshop: { height: 2050, color: '#fff1d5', radiusMm: 2800, intensity: 4 },
}

const MIN_AREA_MM2 = 2_000_000
const FURNITURE_GAP_MM = 100
const WINDOW_CLEARANCE_MM = 600

function frame(a: PointMm, b: PointMm) {
  const dx = b.x - a.x, dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  const tangent = { x: dx / length, y: dy / length }
  const heading = Math.atan2(dy, dx) * 180 / Math.PI
  return { origin: a, tangent, normal: { x: -tangent.y, y: tangent.x }, length, heading }
}

function turn(a: PointMm, b: PointMm, c: PointMm) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** A fan about the first vertex keeps the centroid independent of shared-wall subdivisions. */
function convexLayout(polygon: PointMm[]) {
  const ring = polygon.filter((p, i) => {
    const next = polygon[(i + 1) % polygon.length]
    return p.x !== next.x || p.y !== next.y
  })
  const turns = ring.map((p, i) => turn(p, ring[(i + 1) % ring.length], ring[(i + 2) % ring.length]))
  if (turns.some(t => t < 0) && turns.some(t => t > 0)) return
  if (turns.some(t => t < 0)) ring.reverse()
  const origin = ring[0]
  let weight = 0, x = 0, y = 0
  for (let i = 1; i < ring.length - 1; i++) {
    const a = ring[i], b = ring[i + 1], area = turn(origin, a, b)
    weight += area
    x += ((a.x - origin.x) + (b.x - origin.x)) * area
    y += ((a.y - origin.y) + (b.y - origin.y)) * area
  }
  const center = { x: origin.x + x / (3 * weight), y: origin.y + y / (3 * weight) }
  const vertices = ring.filter((p, i) => turn(ring[(i + ring.length - 1) % ring.length], p, ring[(i + 1) % ring.length]) !== 0)
  const sides = vertices.map((p, i) => frame(p, vertices[(i + 1) % vertices.length])).sort((a, b) => b.length - a.length)
  const extent = vertices.reduce((max, p) => Math.max(max, Math.hypot(p.x - center.x, p.y - center.y)), 0)
  return { ring, center, sides, extent }
}

type Layout = NonNullable<ReturnType<typeof convexLayout>>

/** When existing objects cut across a spoke, protect a walkable detour as well.
 * Search from the closest free point to the centroid. Only the selected paths
 * consume space, and every link is checked at its full width, including diagonals. */
function reserveDetours(
  { center, sides, extent }: Layout, doors: PointMm[], existing: FillClearance, blocked: FillClearance, inset: number,
) {
  const radius = 425
  const clear = (a: PointMm, b: PointMm) => !existing.blocks(streetFootprint([a, b]), radius)
  if (doors.every(door => clear(center, door))) return true

  type Step = { point: PointMm; x: number; y: number; previous?: Step }
  const pitch = Math.max(200, extent / 32)
  const axis = { ...sides[0], origin: center }
  const inside = (p: PointMm) => sides.every(({ origin, normal }) =>
    (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y >= radius + inset)
  const limit = Math.ceil(extent / pitch)
  let start: Step | undefined
  for (let x = -limit; x <= limit; x++) for (let y = -limit; y <= limit; y++) {
    if (start && x * x + y * y >= start.x ** 2 + start.y ** 2) continue
    const point = at(axis, x * pitch, y * pitch)
    if (inside(point) && clear(point, point)) start = { point, x, y }
  }
  if (!start) return false
  const queue: Step[] = [start]
  const visited = new Set([`${start.x}/${start.y}`])
  const remaining = new Set(doors)
  for (const step of queue) {
    for (const door of remaining) {
      if (!clear(step.point, door)) continue
      blocked.add(streetFootprint([step.point, door]), radius)
      for (let link = step; link.previous; link = link.previous) {
        blocked.add(streetFootprint([link.previous.point, link.point]), radius)
      }
      remaining.delete(door)
    }
    if (!remaining.size) return true
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = step.x + dx, y = step.y + dy
      if (Math.abs(x) > limit || Math.abs(y) > limit) continue
      const key = `${x}/${y}`
      if (visited.has(key)) continue
      const point = at(axis, x * pitch, y * pitch)
      if (!inside(point) || !clear(step.point, point)) continue
      visited.add(key)
      queue.push({ point, x, y, previous: step })
    }
  }
  return false
}

function roomClearance(doc: WorldDocumentV2, room: RoomV2, layout: Layout, options: RoomFurnishOptions) {
  const { ring, center, sides, extent } = layout
  const blocked = new FillClearance(2000)
  const doors: PointMm[] = []
  const windows: { span: ReturnType<typeof streetFootprint>; sill: number }[] = []
  const includeSecrets = options.includeSecretOpenings ?? room.visibility === 'gm'
  const aisleRadius = options.purpose === 'warehouse' ? 600 : 450
  let inset = 190
  blocked.add(streetFootprint([center, center]), aisleRadius)
  for (const wall of doc.walls) {
    if (wall.floorId !== room.floorId || !wall.roomIds.includes(room.id)) continue
    const axis = frame(wall.startMm, wall.endMm)
    if (!axis.length) continue
    inset = Math.max(inset, wall.thicknessMm / 2 + 80)
    blocked.add(streetFootprint([wall.startMm, wall.endMm]), wall.thicknessMm / 2 + 50)
    for (const opening of wall.openings) {
      if (opening.secret && !opening.revealed && !includeSecrets) continue
      const { centerOffsetMm: offset, widthMm: width } = opening
      const span = streetFootprint([at(axis, offset - width / 2, 0), at(axis, offset + width / 2, 0)])
      if (opening.kind === 'window') {
        windows.push({ span, sill: opening.sillMm })
        continue
      }
      const door = at(axis, offset, 0)
      doors.push(door)
      // Enclose the full quarter-circle sweep from either jamb, even on reversed shared walls.
      blocked.add(propFootprint(door, width + 200, 2 * width + wall.thicknessMm, axis.heading))
      blocked.add(span, 750)
      // Convexity keeps the whole spoke inside. All entrances share the same turning area.
      blocked.add(streetFootprint([door, center]), Math.max(aisleRadius, width / 2))
    }
  }
  if (options.purpose === 'warehouse') {
    const { origin, normal } = sides[0]
    const depth = (p: PointMm) => (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y
    const span = ring.reduce((max, p) => Math.max(max, depth(p)), 0)
    // A narrow store can fit one row of shallow shelves with the lane against the opposite wall.
    const narrow = span < 2 * (inset + shelf.size[1] + aisleRadius)
    const radius = narrow ? Math.max(425, Math.min(aisleRadius, (span - 2 * inset - 400) / 2)) : aisleRadius
    const offset = narrow ? span - inset - radius - depth(center) : 0
    const axis = { ...sides[0], origin: center }
    blocked.add(streetFootprint([at(axis, -extent, offset), at(axis, extent, offset)]), radius)
  }

  const grid = getTacticalGrid(doc)
  const boundary = streetFootprint(ring)
  const existing = new FillClearance(2000)
  let hasFurniture = false
  for (const prop of doc.props) {
    if (prop.floorId !== room.floorId) continue
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const scale = prop.token ? 1 : prop.scale ?? 1
    const shape = propFootprint(prop.positionMm, width * scale, depth * scale, prop.rotationDeg)
    // Include unassigned tokens and objects straddling the boundary, even with their centre outside.
    if (prop.roomId !== room.id && !streetFootprintsOverlap(shape, boundary)) continue
    blocked.add(shape, FURNITURE_GAP_MM)
    existing.add(shape)
    hasFurniture = true
  }
  const connected = !hasFurniture || reserveDetours(layout, doors, existing, blocked, inset)
  return { blocked, windows, inset, hasFurniture, connected }
}

/** Use free sill space for low storage before taking the walking space beside a bed or rack. */
function* windowSites(
  windows: ReturnType<typeof roomClearance>['windows'], center: PointMm, inset: number, [width, depth, height]: Size,
) {
  for (const { span, sill } of windows) {
    if (height >= sill) continue
    const [a, b] = span.points
    const side = turn(a, b, center) > 0 ? frame(a, b) : frame(b, a)
    if (!side.length) continue
    const offset = Math.max(0, (side.length - width) / 2)
    for (const shift of offset ? [0, -offset, offset] : [0]) {
      yield { point: at(side, side.length / 2 + shift, inset + depth / 2), heading: side.heading }
    }
  }
}

function* adjacentSites(anchor: Placed, item: Item, [width, depth]: Size) {
  const { cos, sin } = propRotationAxes(anchor.rotationDeg)
  const axis: RoadFrame = { origin: anchor.positionMm, tangent: { x: cos, y: sin }, normal: { x: -sin, y: cos } }
  const seat = item === stool || item === bench
  const x = (width + anchor.sizeMm.width) / 2 + 140
  const y = (depth + anchor.sizeMm.depth) / 2 + 170
  for (const sign of [1, -1]) {
    const point = seat ? at(axis, 0, sign * y) : at(axis, sign * x, 0)
    yield { point, heading: anchor.rotationDeg + (seat && sign > 0 ? 180 : 0) }
  }
}

/** Try the wall faces, a second row clear of low windows, then the interior.
 * Bounded sampling also keeps a blocked, unusually large room cheap to reject. */
function* roomSites(
  { sides, center }: Layout, item: Item, [width, depth]: Size, inset: number, rng: ReturnType<typeof createSeededRng>,
) {
  const first = rng.int(0, sides.filter(side => side.length >= sides[0].length * 0.8).length - 1)
  const ordered = [sides[first], ...sides.filter((_, i) => i !== first)]
  const fraction = rng.next()
  const rows = [inset, Math.max(inset + 460, WINDOW_CLEARANCE_MM + 30)]
  if (item === table) rows.unshift(inset + 800) // space for a bench on the wall side
  const primary = sides[0]
  const middle = (center.x - primary.origin.x) * primary.normal.x + (center.y - primary.origin.y) * primary.normal.y
  const step = Math.max(360, middle / 10)
  for (let y = inset + 1000; y < middle + step; y += step) rows.push(y)

  for (const row of rows) for (const sideways of item === bed ? [true, false] : [false, true]) {
    const halfWidth = (sideways ? depth : width) / 2
    const halfDepth = (sideways ? width : depth) / 2
    for (const side of ordered) {
      const span = Math.max(0, side.length - 2 * (inset + halfWidth))
      const site = (t: number) => ({
        point: at(side, side.length / 2 + (t - 0.5) * span, row + halfDepth),
        heading: side.heading + (sideways ? 90 : 0),
      })
      yield site(fraction)
      if (!span) continue
      const intervals = Math.min(48, Math.ceil(span / 230))
      const start = Math.floor(fraction * (intervals + 1))
      for (let i = 0; i <= intervals; i++) {
        yield site(((start + i) % (intervals + 1)) / intervals)
      }
    }
  }
}

/** Pure plan for one editable room. IDs and the atomic edit belong to the caller. */
export function planRoomFurnishing(
  doc: WorldDocumentV2,
  roomId: Id,
  options: RoomFurnishOptions,
): RoomFurnishResult {
  const room = doc.rooms.find(candidate => candidate.id === roomId)
  if (!room) return { ok: false, reason: '找不到要陈设的房间。' }
  const purpose = ROOM_FURNISH_PURPOSES.find(entry => entry.value === options.purpose)
  if (!purpose) return { ok: false, reason: '请选择酒馆、卧室、仓库或工坊。' }
  if (!Number.isFinite(options.seed)) return { ok: false, reason: '陈设种子必须是有限数字。' }
  if (!isSimplePolygonMm(room.polygonMm)) return { ok: false, reason: '房间轮廓自交、退化或面积过小，请修正边界。' }
  const layout = convexLayout(room.polygonMm)
  if (!layout) return { ok: false, reason: '暂不支持凹多边形房间，请先拆分为凸多边形。' }
  const area = polygonAreaMm2(layout.ring)
  if (area < MIN_AREA_MM2) return { ok: false, reason: '房间面积过小，一键陈设至少需要 2 平方米。' }

  const rng = createSeededRng(options.seed)
  const { blocked, windows, inset, hasFurniture, connected } = roomClearance(doc, room, layout, options)
  if (!connected) return { ok: false, reason: '已有家具或棋子阻挡门口或通道，请先腾出通往房间中心的空间。' }
  const meta = {
    floorId: room.floorId, roomId, layerId: room.layerId, visibility: room.visibility, packId: room.packId,
    elevationMm: room.elevationMm, supportElevationMm: room.elevationMm, spaceId: room.spaceId, nameOrigin: 'generated' as const,
  }
  const props: Placed[] = []
  const place = (item: Item, near?: Placed): Placed | undefined => {
    const sizes = item.compact ? [item.size, item.compact] : [item.size]
    for (const size of sizes) {
      const [width, depth, height] = size
      const groups = [roomSites(layout, item, size, inset, rng)]
      if (near) groups.unshift(adjacentSites(near, item, size))
      if (item === crate || item === sack) groups.unshift(windowSites(windows, layout.center, inset, size))
      for (const group of groups) for (const { point, heading } of group) {
        const positionMm = roundPoint(point)
        const rotationDeg = ((Math.round(heading * 1000) + 360000) % 360000) / 1000
        const shape = propFootprint(positionMm, width, depth, rotationDeg)
        if (!shape.points.every(corner => pointInPolygonMm(corner, layout.ring)) || blocked.blocks(shape, 0)) continue
        const top = height + (item === bar ? 140 : 0)
        if (windows.some(w => top >= w.sill && streetFootprintsOverlap(shape, w.span, WINDOW_CLEARANCE_MM))) continue
        const prop: Placed = {
          ...meta, positionMm, rotationDeg, sizeMm: { width, depth, height }, layer: 'object',
          category: item.category, name: item.name,
        }
        blocked.add(shape, FURNITURE_GAP_MM)
        props.push(prop)
        if (item === bar) props.push({
          ...prop, category: 'tableware', name: '吧台杯盘', sizeMm: { width: 360, depth: 260, height: 140 },
          elevationMm: prop.elevationMm + height, supportElevationMm: prop.elevationMm + height,
        })
        return prop
      }
    }
  }

  let taskLight: Placed | undefined
  switch (options.purpose) {
    case 'tavern': {
      const counter = place(bar)
      place(barrel, counter)
      for (let i = 0; i < Math.min(3, 1 + Math.floor(area / 36_000_000)); i++) {
        const dining = place(table)
        if (!dining) break
        place(stool, dining)
        place(bench, dining)
      }
      if (counter) place(stool, counter)
      break
    }
    case 'bedroom': {
      taskLight = place(bed)
      const writing = place(desk)
      place(stool, writing)
      place(crate, taskLight)
      break
    }
    case 'warehouse': {
      let previous = place(shelf)
      const count = Math.min(8, 2 + Math.floor(area / 12_000_000))
      for (let i = 1; previous && i < count; i++) previous = place(shelf, previous)
      const box = place(crate)
      place(sack, box)
      place(barrel)
      if (area >= 18_000_000) place(crate, box)
      break
    }
    case 'workshop': {
      taskLight = place(workbench)
      const rack = place(tools, taskLight)
      place(stool, taskLight)
      place(crate, rack)
      break
    }
  }
  if (!props.length) return {
    ok: false, reason: hasFurniture
      ? '避让已有家具和棋子后，没有足够的空位，请先腾出空间。'
      : '房间过窄或门窗及通道占用空间过多，无法安全摆放家具。',
  }
  const lights: Omit<LightV2, 'id'>[] = []
  if (options.includeLights !== false) {
    const { height, ...source } = lighting[options.purpose]
    const positionMm = roundPoint(taskLight?.positionMm ?? layout.center)
    lights.push({
      floorId: room.floorId, roomId, visibility: room.visibility, positionMm, elevationMm: room.elevationMm + height,
      ...(room.layerId !== undefined && { layerId: room.layerId }),
      ...(room.spaceId !== undefined && { spaceId: room.spaceId }),
      ...source,
    })
  }
  return { ok: true, props, lights, summary: `${purpose.label}陈设共 ${props.length} 件物件、${lights.length} 盏灯。` }
}
