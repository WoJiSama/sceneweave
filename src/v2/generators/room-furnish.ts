import {
  distancePointToSegmentMm, getTacticalGrid, getTokenFootprintMm, isSimplePolygonMm, pointInPolygonMm,
  polygonAreaMm2, propRotationAxes,
  type Id, type LightV2, type PointMm, type PropGlowV2, type PropV2, type RoomCarveKind, type RoomV2,
  type WorldDocumentV2,
} from '@sceneweave/core'
import { FillClearance, propFootprint } from './prop-fill-clearance.js'
import { createSeededRng } from './rng.js'
import { at, roundPoint, type RoadFrame } from './street-layout.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

export type RoomFurnishPurpose =
  | 'tavern'
  | 'bedroom'
  | 'warehouse'
  | 'workshop'
  | 'prison'
  | 'crypt'
  | 'cavern-camp'
  | 'library'
  | 'shrine'
  | 'kitchen'

export const ROOM_FURNISH_PURPOSES = [
  { value: 'tavern', label: '酒馆' },
  { value: 'bedroom', label: '卧室' },
  { value: 'warehouse', label: '仓库' },
  { value: 'workshop', label: '工坊' },
  { value: 'prison', label: '地牢牢房' },
  { value: 'crypt', label: '地下墓穴' },
  { value: 'cavern-camp', label: '洞穴营地' },
  { value: 'library', label: '书房图书馆' },
  { value: 'shrine', label: '神殿祭坛' },
  { value: 'kitchen', label: '厨房餐厅' },
] as const satisfies readonly { value: RoomFurnishPurpose; label: string }[]

export function defaultFurnishPurposeForCarveKind(carveKind?: RoomCarveKind): RoomFurnishPurpose {
  if (carveKind === 'cavern') return 'cavern-camp'
  if (carveKind === 'dungeon') return 'crypt'
  return 'tavern'
}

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
  layer?: PropV2['layer']
  glow?: PropGlowV2
}

interface WallSide extends RoadFrame {
  length: number
  heading: number
  isHole: boolean
}

// Existing 4 themes' furniture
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

// New 6 themes' props
const ironCage: Item = { category: 'iron-cage', name: '锻铁囚笼', size: [1120, 1080, 1950], compact: [920, 880, 1850] }
const chainRing: Item = { category: 'chain-ring', name: '锈铁锁链环', size: [420, 300, 110], layer: 'ground' }
const prisonBench: Item = { category: 'wooden-bench', name: '囚室木凳', size: [1180, 370, 460], compact: [900, 350, 450] }
const prisonBucket: Item = { category: 'barrel', name: '木桶', size: [560, 560, 740] }
const rubblePile: Item = { category: 'rubble-pile', name: '碎石瓦砾堆', size: [1100, 780, 360], compact: [780, 580, 300], layer: 'ground' }
const dimBrazier: Item = {
  category: 'brazier', name: '壁边火盆', size: [620, 620, 900],
  glow: { color: '#ff9648', radiusMm: 2600, intensity: 0.75, flicker: 0.16 },
}

const sarcophagus: Item = { category: 'sarcophagus', name: '雕纹石棺', size: [970, 2180, 870], compact: [820, 1820, 800] }
const graveSlab: Item = { category: 'grave-slab', name: '墓铭石板', size: [850, 1700, 140], compact: [720, 1300, 130], layer: 'ground' }
const burialUrn: Item = { category: 'burial-urn', name: '墓葬陶瓮', size: [390, 390, 650] }
const brokenStatue: Item = { category: 'broken-statue', name: '残破石像', size: [950, 780, 1550], compact: [760, 640, 1380] }
const candleCluster: Item = {
  category: 'candle-cluster', name: '滴蜡烛丛', size: [360, 290, 270],
  glow: { color: '#ffd088', radiusMm: 1650, intensity: 0.58, flicker: 0.11 },
}
const columnBase: Item = { category: 'column-base', name: '断柱基座', size: [850, 850, 680], compact: [680, 680, 620] }

const campfire: Item = {
  category: 'campfire', name: '围石篝火', size: [1050, 1000, 660], compact: [850, 820, 580],
  glow: { color: '#ff914d', radiusMm: 4200, intensity: 1.35, flicker: 0.2 },
}
const bedroll: Item = { category: 'bedroll', name: '行军睡卷', size: [720, 1850, 160], compact: [640, 1600, 150], layer: 'ground' }
const tent: Item = { category: 'tent', name: '帆布帐篷', size: [2200, 1700, 1450], compact: [1750, 1380, 1320] }
const rucksack: Item = { category: 'rucksack', name: '巡林行囊', size: [470, 330, 520] }
const campCrate: Item = { category: 'crate', name: '补给木箱', size: [670, 480, 520], compact: [500, 370, 420] }
const waterBarrel: Item = { category: 'barrel', name: '饮水木桶', size: [630, 630, 860] }
const boulder: Item = { category: 'boulder', name: '洞穴岩块', size: [1200, 900, 780], compact: [840, 660, 600] }
const fallenLog: Item = { category: 'fallen-log', name: '干柴倒木', size: [1850, 460, 420], compact: [1220, 380, 360] }

const bookshelf: Item = { category: 'tool-rack', name: '书架', size: [1250, 450, 1900], compact: [900, 380, 1720] }
const readingTable: Item = { category: 'watch-table', name: '阅览长桌', size: [1450, 760, 760], compact: [1050, 580, 740] }
const studyStool: Item = { category: 'stool', name: '阅览圆凳', size: [400, 400, 450] }
const studyBench: Item = { category: 'wooden-bench', name: '阅览长凳', size: [1180, 370, 460] }
const mapRoll: Item = { category: 'map-roll', name: '卷轴图册', size: [400, 180, 110] }
const studyLantern: Item = {
  category: 'lantern', name: '阅读提灯', size: [270, 270, 470],
  glow: { color: '#ffba73', radiusMm: 2600, intensity: 0.9, flicker: 0.05 },
}

const stoneAltar: Item = { category: 'stone-altar', name: '仪式石祭坛', size: [1450, 880, 1050], compact: [1100, 720, 960] }
const ceremonyBasin: Item = { category: 'ceremony-basin', name: '仪式石盆', size: [790, 790, 830] }
const ritualBrazier: Item = {
  category: 'brazier', name: '圣火铜盆', size: [690, 690, 920],
  glow: { color: '#ffa45b', radiusMm: 3200, intensity: 1.05, flicker: 0.12 },
}
const stoneBench: Item = { category: 'stone-bench', name: '祈祷石凳', size: [1350, 460, 520], compact: [980, 400, 480] }

const stove: Item = {
  category: 'stove-masonry', name: '砖石炉灶', size: [1200, 850, 1100], compact: [920, 680, 1020],
  glow: { color: '#ff8a42', radiusMm: 2600, intensity: 0.9, flicker: 0.14 },
}
const kitchenCounter: Item = { category: 'counter-kitchen', name: '备餐案台', size: [1700, 650, 900], compact: [1150, 500, 880] }
const cauldron: Item = { category: 'cauldron', name: '铸铁大锅', size: [650, 650, 530] }
const flourSack: Item = { category: 'grain-sack', name: '面粉麻袋', size: [520, 460, 490] }

const lighting: Record<RoomFurnishPurpose, { height: number; color: string; radiusMm: number; intensity: number; flicker?: number }> = {
  tavern: { height: 2240, color: '#ffbd75', radiusMm: 3400, intensity: 3.4 },
  bedroom: { height: 1480, color: '#ffdaaa', radiusMm: 2100, intensity: 1.8 },
  warehouse: { height: 2350, color: '#ffe6b8', radiusMm: 3800, intensity: 3 },
  workshop: { height: 2050, color: '#fff1d5', radiusMm: 2800, intensity: 4 },
  prison: { height: 1850, color: '#ff9d5c', radiusMm: 2800, intensity: 2.0, flicker: 0.14 },
  crypt: { height: 1750, color: '#c8d6ff', radiusMm: 2600, intensity: 1.5, flicker: 0.06 },
  'cavern-camp': { height: 1150, color: '#ff944d', radiusMm: 4200, intensity: 3.6, flicker: 0.2 },
  library: { height: 2150, color: '#ffcb86', radiusMm: 3200, intensity: 3.0 },
  shrine: { height: 2100, color: '#ffc57a', radiusMm: 3600, intensity: 3.2, flicker: 0.08 },
  kitchen: { height: 2150, color: '#ffbc70', radiusMm: 3300, intensity: 3.2, flicker: 0.06 },
}

const MIN_AREA_MM2 = 2_000_000
const MIN_USABLE_WALL_MM = 900
const FURNITURE_GAP_MM = 100
const WINDOW_CLEARANCE_MM = 600
const HOLE_MARGIN_MM = 60

function frame(a: PointMm, b: PointMm): Omit<WallSide, 'isHole'> {
  const dx = b.x - a.x, dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  const tangent = { x: dx / length, y: dy / length }
  const heading = Math.atan2(dy, dx) * 180 / Math.PI
  return { origin: a, tangent, normal: { x: -tangent.y, y: tangent.x }, length, heading }
}

function turn(a: PointMm, b: PointMm, c: PointMm) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function signedAreaMm2(ring: readonly PointMm[]) {
  let sum = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

function cleanRing(polygon: readonly PointMm[]): PointMm[] {
  return polygon.filter((p, i) => {
    const next = polygon[(i + 1) % polygon.length]
    return p.x !== next.x || p.y !== next.y
  })
}

function collapseCollinear(ring: readonly PointMm[]): PointMm[] {
  if (ring.length <= 3) return [...ring]
  const out = ring.filter((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length]
    const next = ring[(i + 1) % ring.length]
    return Math.abs(turn(prev, p, next)) > 1e-6
  })
  return out.length >= 3 ? out : [...ring]
}

function isConvexRing(ring: readonly PointMm[]): boolean {
  let hasPos = false, hasNeg = false
  for (let i = 0; i < ring.length; i++) {
    const t = turn(ring[i], ring[(i + 1) % ring.length], ring[(i + 2) % ring.length])
    if (t > 0) hasPos = true
    else if (t < 0) hasNeg = true
    if (hasPos && hasNeg) return false
  }
  return hasPos || hasNeg
}

function insideRoom(point: PointMm, ring: PointMm[], holes: PointMm[][]): boolean {
  if (!pointInPolygonMm(point, ring)) return false
  for (const hole of holes) {
    if (pointInPolygonMm(point, hole)) return false
  }
  return true
}

function segmentsCross(a: PointMm, b: PointMm, c: PointMm, d: PointMm): boolean {
  const maxAx = Math.max(a.x, b.x), minAx = Math.min(a.x, b.x)
  const maxCx = Math.max(c.x, d.x), minCx = Math.min(c.x, d.x)
  if (maxAx < minCx || maxCx < minAx) return false
  const maxAy = Math.max(a.y, b.y), minAy = Math.min(a.y, b.y)
  const maxCy = Math.max(c.y, d.y), minCy = Math.min(c.y, d.y)
  if (maxAy < minCy || maxCy < minAy) return false
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0
}

function ringEdgesCrossSegment(a: PointMm, b: PointMm, ring: readonly PointMm[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    if (segmentsCross(a, b, ring[i], ring[(i + 1) % ring.length])) return true
  }
  return false
}

function segmentClearOfRoom(a: PointMm, b: PointMm, ring: PointMm[], holes: PointMm[][]): boolean {
  if (!insideRoom(a, ring, holes) || !insideRoom(b, ring, holes)) return false
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  if (!insideRoom(mid, ring, holes)) return false
  if (ringEdgesCrossSegment(a, b, ring)) return false
  for (const hole of holes) {
    if (ringEdgesCrossSegment(a, b, hole)) return false
  }
  return true
}

function minDistanceToRingEdges(point: PointMm, ring: readonly PointMm[]): number {
  let best = Infinity
  for (let i = 0; i < ring.length; i++) {
    const d = distancePointToSegmentMm(point, ring[i], ring[(i + 1) % ring.length]).distMm
    if (d < best) best = d
  }
  return best
}

function minDistanceToRoomBoundaries(point: PointMm, ring: readonly PointMm[], holes: readonly PointMm[][]): number {
  let best = minDistanceToRingEdges(point, ring)
  for (const hole of holes) {
    const d = minDistanceToRingEdges(point, hole)
    if (d < best) best = d
  }
  return best
}

function shapeFitsInsideRoom(shape: ReturnType<typeof streetFootprint>, ring: PointMm[], holes: PointMm[][], holeFootprints: readonly ReturnType<typeof streetFootprint>[]): boolean {
  const corners = shape.points
  if (!corners.every(corner => insideRoom(corner, ring, holes))) return false
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length]
    if (ringEdgesCrossSegment(a, b, ring)) return false
  }
  for (const holeShape of holeFootprints) {
    if (streetFootprintsOverlap(shape, holeShape, 0)) return false
  }
  return true
}

function fanCentroid(ring: readonly PointMm[]): PointMm {
  const origin = ring[0]
  let weight = 0, x = 0, y = 0
  for (let i = 1; i < ring.length - 1; i++) {
    const a = ring[i], b = ring[i + 1], area = turn(origin, a, b)
    weight += area
    x += ((a.x - origin.x) + (b.x - origin.x)) * area
    y += ((a.y - origin.y) + (b.y - origin.y)) * area
  }
  return { x: origin.x + x / (3 * weight), y: origin.y + y / (3 * weight) }
}

function findInteriorHub(ring: PointMm[], holes: PointMm[][], bounds: { minX: number; minY: number; maxX: number; maxY: number }): PointMm {
  const candidate = fanCentroid(ring)
  if (insideRoom(candidate, ring, holes) && minDistanceToRoomBoundaries(candidate, ring, holes) >= 450) {
    return candidate
  }
  const width = bounds.maxX - bounds.minX
  const height = bounds.maxY - bounds.minY
  const pitch = Math.max(200, Math.min(width, height) / 14)
  let bestPoint: PointMm = candidate
  let bestDist = -1
  for (let x = bounds.minX + pitch / 2; x < bounds.maxX; x += pitch) {
    for (let y = bounds.minY + pitch / 2; y < bounds.maxY; y += pitch) {
      const p = { x, y }
      if (!insideRoom(p, ring, holes)) continue
      const d = minDistanceToRoomBoundaries(p, ring, holes)
      if (d > bestDist) {
        bestDist = d
        bestPoint = p
      }
    }
  }
  return bestDist >= 0 ? bestPoint : candidate
}

function buildInwardSide(a: PointMm, b: PointMm, ring: PointMm[], holes: PointMm[][], isHole: boolean): WallSide | undefined {
  if (a.x === b.x && a.y === b.y) return undefined
  const raw = frame(a, b)
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  for (const step of [25, 8, 2]) {
    const pos = { x: mid.x + raw.normal.x * step, y: mid.y + raw.normal.y * step }
    if (insideRoom(pos, ring, holes)) return { ...raw, isHole }
    const neg = { x: mid.x - raw.normal.x * step, y: mid.y - raw.normal.y * step }
    if (insideRoom(neg, ring, holes)) {
      const flipped = frame(b, a)
      return { ...flipped, isHole }
    }
  }
  return { ...raw, isHole }
}

/** General polygon layout supporting convex, concave (L/T/organic), and pillar-holed rooms. */
function polygonLayout(polygon: readonly PointMm[], rawHoles?: readonly PointMm[][]) {
  const ring = cleanRing(polygon)
  if (ring.length < 3) return undefined
  const signed = signedAreaMm2(ring)
  if (!Number.isFinite(signed) || signed === 0) return undefined
  if (signed < 0) ring.reverse()

  const holes: PointMm[][] = []
  for (const rawHole of rawHoles ?? []) {
    const hole = cleanRing(rawHole)
    if (hole.length < 3) continue
    const hArea = signedAreaMm2(hole)
    if (!Number.isFinite(hArea) || Math.abs(hArea) < 1) continue
    if (hArea > 0) hole.reverse()
    holes.push(hole)
  }

  const convex = isConvexRing(ring) && holes.length === 0
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const { x, y } of ring) {
    if (x < bounds.minX) bounds.minX = x
    if (y < bounds.minY) bounds.minY = y
    if (x > bounds.maxX) bounds.maxX = x
    if (y > bounds.maxY) bounds.maxY = y
  }

  const center = convex ? fanCentroid(ring) : findInteriorHub(ring, holes, bounds)
  const vertices = collapseCollinear(ring)
  const outerSides: WallSide[] = []
  for (let i = 0; i < vertices.length; i++) {
    const side = buildInwardSide(vertices[i], vertices[(i + 1) % vertices.length], ring, holes, false)
    if (side) outerSides.push(side)
  }
  if (!outerSides.length) return undefined
  outerSides.sort((a, b) => b.length - a.length)

  const usableOuter = outerSides.filter(s => s.length >= MIN_USABLE_WALL_MM)
  const sides = convex ? outerSides : (usableOuter.length ? usableOuter : outerSides)

  const holeSides: WallSide[] = []
  for (const hole of holes) {
    const hv = collapseCollinear(hole)
    for (let i = 0; i < hv.length; i++) {
      const side = buildInwardSide(hv[i], hv[(i + 1) % hv.length], ring, holes, true)
      if (side && side.length >= MIN_USABLE_WALL_MM) holeSides.push(side)
    }
  }
  holeSides.sort((a, b) => b.length - a.length)

  const holeFootprints = holes.map(h => streetFootprint(h))
  const extent = vertices.reduce((max, p) => Math.max(max, Math.hypot(p.x - center.x, p.y - center.y)), 0)
  const holeArea = holes.reduce((sum, h) => sum + polygonAreaMm2(h), 0)
  const area = Math.max(0, polygonAreaMm2(ring) - holeArea)

  return { ring, holes, holeFootprints, convex, bounds, center, sides, holeSides, extent, area }
}

type Layout = NonNullable<ReturnType<typeof polygonLayout>>

/** Protect walkable detours when existing objects, concave walls, or pillar holes break direct spokes. */
function reserveDetours(
  layout: Layout, doors: PointMm[], existing: FillClearance, blocked: FillClearance, inset: number,
) {
  const { center, sides, extent, ring, holes } = layout
  const radius = 425
  const clear = (a: PointMm, b: PointMm) =>
    !existing.blocks(streetFootprint([a, b]), radius)
    && (layout.convex || segmentClearOfRoom(a, b, ring, holes))
  if (doors.every(door => clear(center, door))) return true

  type Step = { point: PointMm; x: number; y: number; previous?: Step }
  const pitch = Math.max(200, extent / 32)
  const axis = { ...sides[0], origin: center }
  const inside = (p: PointMm) => layout.convex
    ? sides.every(({ origin, normal }) => (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y >= radius + inset)
    : insideRoom(p, ring, holes) && minDistanceToRoomBoundaries(p, ring, holes) >= radius + inset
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
  const { ring, holes, holeFootprints, convex, center, sides, extent } = layout
  const blocked = new FillClearance(2000)
  const doors: PointMm[] = []
  const windows: { span: ReturnType<typeof streetFootprint>; sill: number }[] = []
  const includeSecrets = options.includeSecretOpenings ?? room.visibility === 'gm'
  const aisleRadius = options.purpose === 'warehouse' ? 600 : 450
  let inset = 190
  blocked.add(streetFootprint([center, center]), aisleRadius)

  for (const holeShape of holeFootprints) {
    blocked.add(holeShape, HOLE_MARGIN_MM)
  }

  let needsDetour = false
  for (const wall of doc.walls) {
    if (wall.floorId !== room.floorId || !wall.roomIds.includes(room.id)) continue
    const axis = frame(wall.startMm, wall.endMm)
    if (!axis.length) continue
    const inward = buildInwardSide(wall.startMm, wall.endMm, ring, holes, false)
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
      const doorEntry = inward
        ? { x: door.x + inward.normal.x * (wall.thicknessMm / 2 + 120), y: door.y + inward.normal.y * (wall.thicknessMm / 2 + 120) }
        : door
      const anchor = convex || !insideRoom(doorEntry, ring, holes) ? door : doorEntry
      doors.push(anchor)
      blocked.add(propFootprint(door, width + 200, 2 * width + wall.thicknessMm, axis.heading))
      blocked.add(span, 750)
      if (convex || segmentClearOfRoom(anchor, center, ring, holes)) {
        blocked.add(streetFootprint([door, center]), Math.max(aisleRadius, width / 2))
      } else {
        needsDetour = true
      }
    }
  }

  if (options.purpose === 'warehouse') {
    const primary = sides[0]
    const axis = { ...primary, origin: center }
    if (convex) {
      const depth = (p: PointMm) => (p.x - primary.origin.x) * primary.normal.x + (p.y - primary.origin.y) * primary.normal.y
      const span = ring.reduce((max, p) => Math.max(max, depth(p)), 0)
      const narrow = span < 2 * (inset + shelf.size[1] + aisleRadius)
      const radius = narrow ? Math.max(425, Math.min(aisleRadius, (span - 2 * inset - 400) / 2)) : aisleRadius
      const offset = narrow ? span - inset - radius - depth(center) : 0
      blocked.add(streetFootprint([at(axis, -extent, offset), at(axis, extent, offset)]), radius)
    } else {
      // Reserve the interior span of the aisle line near the hub without cutting across notches or pillars.
      let left = 0, right = 0
      const step = 300
      for (let d = step; d <= extent; d += step) {
        const p = at(axis, -d, 0)
        if (!insideRoom(p, ring, holes) || minDistanceToRoomBoundaries(p, ring, holes) < aisleRadius) break
        left = -d
      }
      for (let d = step; d <= extent; d += step) {
        const p = at(axis, d, 0)
        if (!insideRoom(p, ring, holes) || minDistanceToRoomBoundaries(p, ring, holes) < aisleRadius) break
        right = d
      }
      if (right - left >= step) {
        blocked.add(streetFootprint([at(axis, left, 0), at(axis, right, 0)]), aisleRadius)
      }
    }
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
    if (prop.roomId !== room.id && !streetFootprintsOverlap(shape, boundary)) continue
    blocked.add(shape, FURNITURE_GAP_MM)
    existing.add(shape)
    hasFurniture = true
  }
  const connected = (!hasFurniture && !needsDetour) || reserveDetours(layout, doors, existing, blocked, inset)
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
  const seat = item === stool || item === bench || item === studyStool || item === studyBench
  const x = (width + anchor.sizeMm.width) / 2 + 140
  const y = (depth + anchor.sizeMm.depth) / 2 + 170
  for (const sign of [1, -1]) {
    const point = seat ? at(axis, 0, sign * y) : at(axis, sign * x, 0)
    yield { point, heading: anchor.rotationDeg + (seat && sign > 0 ? 180 : 0) }
  }
}

/** Interior grid sites inside `room.polygonMm` and outside `room.holesMm` for centerpieces & organic rooms. */
function* interiorGridSites(
  layout: Layout, [width, depth]: readonly [number, number] | Size, inset: number, rng: ReturnType<typeof createSeededRng>, freeRotate = false,
) {
  const { bounds, ring, holes, sides, center } = layout
  const pad = Math.max(inset + Math.min(width, depth) / 2, 220)
  const spanX = bounds.maxX - bounds.minX
  const spanY = bounds.maxY - bounds.minY
  const pitch = Math.max(320, Math.min(spanX, spanY) / 10, Math.max(spanX, spanY) / 16)
  const candidates: PointMm[] = []
  for (let x = bounds.minX + pad; x <= bounds.maxX - pad; x += pitch) {
    for (let y = bounds.minY + pad; y <= bounds.maxY - pad; y += pitch) {
      const p = { x, y }
      if (!insideRoom(p, ring, holes)) continue
      if (minDistanceToRoomBoundaries(p, ring, holes) < pad * 0.7) continue
      candidates.push(p)
    }
  }
  candidates.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y))
  if (!candidates.length) {
    if (insideRoom(center, ring, holes)) candidates.push(center)
    else return
  }
  const baseHeading = sides[0].heading
  const start = rng.int(0, Math.min(candidates.length - 1, 7))
  const ordered = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, 120)
  const rotJitter = freeRotate ? rng.next() * 360 : 0
  for (const point of ordered) {
    yield { point, heading: baseHeading + rotJitter }
  }
}

/** Try the wall faces, a second row clear of low windows, interior grid, and pillar hole edges. */
function* roomSites(
  layout: Layout, item: Item, [width, depth]: Size, inset: number, rng: ReturnType<typeof createSeededRng>,
  includeHoles = true,
) {
  const { sides, holeSides, center } = layout
  const first = rng.int(0, sides.filter(side => side.length >= sides[0].length * 0.8).length - 1)
  const ordered = [sides[first], ...sides.filter((_, i) => i !== first)]
  const fraction = rng.next()
  const rows = [inset, Math.max(inset + 460, WINDOW_CLEARANCE_MM + 30)]
  if (item === table || item === readingTable) rows.unshift(inset + 800)
  const primary = sides[0]
  const middle = Math.abs((center.x - primary.origin.x) * primary.normal.x + (center.y - primary.origin.y) * primary.normal.y)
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

  if (includeHoles && holeSides.length) {
    for (const side of holeSides) {
      const halfWidth = width / 2
      const halfDepth = depth / 2
      const span = Math.max(0, side.length - 2 * (HOLE_MARGIN_MM + halfWidth))
      yield {
        point: at(side, side.length / 2 + (fraction - 0.5) * span, HOLE_MARGIN_MM + 80 + halfDepth),
        heading: side.heading,
      }
    }
  }

  if (!layout.convex) {
    yield* interiorGridSites(layout, [width, depth], inset, rng)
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
  if (!purpose) return { ok: false, reason: '请选择有效的房间陈设用途。' }
  if (!Number.isFinite(options.seed)) return { ok: false, reason: '陈设种子必须是有限数字。' }
  if (!isSimplePolygonMm(room.polygonMm)) return { ok: false, reason: '房间轮廓自交、退化或面积过小，请修正边界。' }
  const layout = polygonLayout(room.polygonMm, room.holesMm)
  if (!layout) return { ok: false, reason: '房间轮廓退化或面积过小，请修正边界。' }
  const area = layout.area
  if (area < MIN_AREA_MM2) return { ok: false, reason: '房间面积过小，一键陈设至少需要 2 平方米。' }

  const rng = createSeededRng(options.seed)
  const { blocked, windows, inset, hasFurniture, connected } = roomClearance(doc, room, layout, options)
  if (!connected) return { ok: false, reason: '已有家具或棋子阻挡门口或通道，请先腾出通往房间中心的空间。' }
  const meta = {
    floorId: room.floorId, roomId, layerId: room.layerId, visibility: room.visibility, packId: room.packId,
    elevationMm: room.elevationMm, supportElevationMm: room.elevationMm, spaceId: room.spaceId, nameOrigin: 'generated' as const,
  }
  const props: Placed[] = []
  let taskLight: Placed | undefined

  const place = (
    item: Item,
    near?: Placed,
    opts?: { preferInterior?: boolean; freeRotate?: boolean; stackOn?: Placed; stackOffsetX?: number },
  ): Placed | undefined => {
    if (opts?.stackOn) {
      const parent = opts.stackOn
      const [width, depth, height] = item.size
      const { cos, sin } = propRotationAxes(parent.rotationDeg)
      const shift = opts.stackOffsetX ?? 0
      const positionMm = roundPoint({
        x: parent.positionMm.x + cos * shift,
        y: parent.positionMm.y + sin * shift,
      })
      const topElev = parent.elevationMm + parent.sizeMm.height
      const stacked: Placed = {
        ...meta, positionMm, rotationDeg: parent.rotationDeg, sizeMm: { width, depth, height },
        elevationMm: topElev, supportElevationMm: topElev,
        layer: item.layer ?? 'object', category: item.category, name: item.name,
        ...(item.glow && { glow: { ...item.glow } }),
      }
      props.push(stacked)
      return stacked
    }

    const sizes = item.compact ? [item.size, item.compact] : [item.size]
    for (const size of sizes) {
      const [width, depth, height] = size
      const groups: Iterable<{ point: PointMm; heading: number }>[] = [roomSites(layout, item, size, inset, rng)]
      if (opts?.preferInterior) groups.unshift(interiorGridSites(layout, size, inset, rng, opts.freeRotate))
      if (near) groups.unshift(adjacentSites(near, item, size))
      if (item === crate || item === sack || item === campCrate || item === flourSack) {
        groups.unshift(windowSites(windows, layout.center, inset, size))
      }
      for (const group of groups) for (const { point, heading } of group) {
        const positionMm = roundPoint(point)
        const rotationDeg = ((Math.round(heading * 1000) + 360000) % 360000) / 1000
        const shape = propFootprint(positionMm, width, depth, rotationDeg)
        if (!shapeFitsInsideRoom(shape, layout.ring, layout.holes, layout.holeFootprints) || blocked.blocks(shape, 0)) continue
        const top = height + (item === bar ? 140 : 0)
        if (windows.some(w => top >= w.sill && streetFootprintsOverlap(shape, w.span, WINDOW_CLEARANCE_MM))) continue
        const prop: Placed = {
          ...meta, positionMm, rotationDeg, sizeMm: { width, depth, height }, layer: item.layer ?? 'object',
          category: item.category, name: item.name,
          ...(item.glow && { glow: { ...item.glow } }),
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
    case 'prison': {
      const cage = place(ironCage)
      place(chainRing, cage)
      place(prisonBench)
      place(prisonBucket, cage)
      place(rubblePile)
      taskLight = place(dimBrazier)
      if (area >= 24_000_000) place(ironCage)
      break
    }
    case 'crypt': {
      taskLight = place(sarcophagus, undefined, { preferInterior: true })
      place(graveSlab, taskLight)
      place(burialUrn, taskLight)
      place(brokenStatue)
      place(candleCluster, taskLight)
      place(columnBase)
      if (area >= 28_000_000) place(graveSlab)
      if (area >= 36_000_000) place(burialUrn)
      break
    }
    case 'cavern-camp': {
      taskLight = place(campfire, undefined, { preferInterior: true })
      place(bedroll, taskLight, { freeRotate: false })
      if (area >= 14_000_000) place(tent)
      place(rucksack, taskLight)
      const box = place(campCrate)
      place(waterBarrel, box)
      place(boulder, undefined, { freeRotate: true })
      place(fallenLog, taskLight)
      if (area >= 26_000_000) place(bedroll, taskLight)
      break
    }
    case 'library': {
      let prevShelf = place(bookshelf)
      const shelfCount = Math.min(5, 2 + Math.floor(area / 16_000_000))
      for (let i = 1; prevShelf && i < shelfCount; i++) prevShelf = place(bookshelf, prevShelf)
      const study = place(readingTable, undefined, { preferInterior: true })
      taskLight = study
      if (study) {
        place(studyStool, study)
        place(studyBench, study)
        place(mapRoll, undefined, { stackOn: study, stackOffsetX: -220 })
        place(candleCluster, undefined, { stackOn: study, stackOffsetX: 220 })
      } else {
        place(studyStool)
        place(mapRoll)
        place(candleCluster)
      }
      place(studyLantern, prevShelf)
      break
    }
    case 'shrine': {
      const altar = place(stoneAltar, undefined, { preferInterior: true })
      taskLight = altar
      place(ceremonyBasin, altar)
      place(ritualBrazier, altar)
      place(candleCluster, altar)
      place(columnBase)
      place(stoneBench)
      if (area >= 24_000_000) place(ritualBrazier)
      if (area >= 30_000_000) place(columnBase)
      break
    }
    case 'kitchen': {
      taskLight = place(stove)
      const counter = place(kitchenCounter, taskLight)
      place(cauldron, taskLight)
      const dining = place(table)
      if (dining) place(bench, dining)
      place(barrel, counter)
      place(flourSack, counter)
      if (counter) {
        place({ category: 'tableware', name: '备餐杯盘', size: [360, 260, 140] }, undefined, { stackOn: counter })
      } else if (dining) {
        place({ category: 'tableware', name: '餐具杯盘', size: [360, 260, 140] }, undefined, { stackOn: dining })
      }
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
