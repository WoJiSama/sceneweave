import { coveredEverywhere, pointInPolygon, polygonValid, polygonsOverlap, polylineBand } from '../geometry/geometry.js'
import type { BoundsMm, PointMm } from '../model/scene.js'
import { OperationRejected } from '../validation/operation-rejection.js'
import { explorationSpaceShape, type ExplorationDirection, type ExplorationPassage, type ExplorationRecipe, type ExplorationSpace } from './exploration.js'

type Direction = ExplorationDirection
const directions: Record<Direction, PointMm> = {
  north: { x: 0, y: -1 }, east: { x: 1, y: 0 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 },
}
const opposite: Record<Direction, Direction> = { north: 'south', east: 'west', south: 'north', west: 'east' }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const same = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
const continuesStraight = (a: PointMm, b: PointMm, c: PointMm) => (b.x - a.x) * (c.y - b.y) === (b.y - a.y) * (c.x - b.x)
  && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) > 0
const round = ({ x, y }: PointMm) => ({ x: Math.round(x) || 0, y: Math.round(y) || 0 })
const mid = (a: PointMm, b: PointMm) => round({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const distance = (a: PointMm, b: PointMm) => Math.hypot(a.x - b.x, a.y - b.y)
const corridors = { corridor: 1500, tunnel: 1350, bridge: 1550, stairs: 1400 }
const sizes: Partial<Record<ExplorationSpace['role'], readonly [number, number]>> = {
  walkway: [3200, 5500], gallery: [6600, 5700], entry: [3900, 3400], pump: [6200, 4800], collapse: [4200, 3100], refuge: [3400, 3300],
}
export const explorationId = (id: string) => `exploration:${id}`
export const explorationFailure = (message: string) => new OperationRejected('invalid_geometry', message)
export const rectangle = ({ x, y, width, height }: BoundsMm) => [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
export const toward = (p: PointMm, direction: Direction, amount: number) => round({ x: p.x + directions[direction].x * amount, y: p.y + directions[direction].y * amount })
export const band = (points: PointMm[], widths: number | number[]) => polylineBand(points, widths).map(round)
export const between = (a: PointMm, b: PointMm, t: number) => round({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
export const worldPoint = (p: PointMm, bounds: BoundsMm) => ({ x: bounds.x + p.x, y: bounds.y + p.y })
const authoredRing = (points: PointMm[], bounds: BoundsMm) => points.map(point => worldPoint(point, bounds))
  .filter((point, i, ring) => !continuesStraight(ring[(i + ring.length - 1) % ring.length], point, ring[(i + 1) % ring.length]))

type PortEdge = [PointMm, PointMm]
type PortOption = { side: Direction; edge: PortEdge }
export interface ExplorationSpacePlan {
  input: ExplorationSpace
  id: string
  groundId: string
  bounds: BoundsMm
  center: PointMm
  ring: PointMm[]
  ports: Record<Direction, PortEdge[]>
  walled: boolean
  shape: NonNullable<ExplorationSpace['shape']>
}
interface Portal extends PortOption { space: ExplorationSpacePlan; point: PointMm }
export interface ExplorationPassagePlan {
  input: ExplorationPassage
  id: string
  from: Portal
  to: Portal
  centerline: PointMm[]
  route: PointMm[]
  width: number
  groundWidth: number
  ring: PointMm[]
  private: boolean
  natural: boolean
}

function outlinePorts(ring: PointMm[]): ExplorationSpacePlan['ports'] {
  const ports: ExplorationSpacePlan['ports'] = { north: [], east: [], south: [], west: [] }
  const winding = Math.sign(ring.reduce((area, a, index) => {
    const b = ring[(index + 1) % ring.length]
    return area + (a.x - ring[0].x) * (b.y - ring[0].y) - (a.y - ring[0].y) * (b.x - ring[0].x)
  }, 0))
  for (const [index, a] of ring.entries()) {
    const b = ring[(index + 1) % ring.length], dx = (b.x - a.x) * winding, dy = (b.y - a.y) * winding
    if (dx && dy) continue
    const side = dx ? dx > 0 ? 'north' : 'south' : dy > 0 ? 'east' : 'west'
    ports[side].push([a, b])
  }
  for (const edges of Object.values(ports)) edges.sort((a, b) => distance(...b) - distance(...a))
  return ports
}

function spacePlan(input: ExplorationSpace, bounds: BoundsMm): ExplorationSpacePlan {
  const id = explorationId(input.id), center = worldPoint(input.at, bounds)
  const shape = explorationSpaceShape(input), walled = shape !== 'open' && shape !== 'cave', groundId = walled ? `${id}:support` : id
  if (input.outlineMm) {
    const ring = authoredRing(input.outlineMm, bounds)
    if (!polygonValid(ring, false) || !pointInPolygon(center, ring, false)) {
      throw explorationFailure(`「${input.name}」需要一圈不自交的边界，且空间中心须位于轮廓内部。`)
    }
    const x = Math.min(...ring.map(p => p.x)), y = Math.min(...ring.map(p => p.y))
    const box = { x, y, width: Math.max(...ring.map(p => p.x)) - x, height: Math.max(...ring.map(p => p.y)) - y }
    return { input, id, groundId, bounds: box, center, ring, ports: outlinePorts(ring), shape, walled }
  }
  const [defaultWidth, defaultDepth] = sizes[input.role] ?? [4800, 4000]
  const width = input.widthMm ?? defaultWidth, height = input.depthMm ?? defaultDepth
  const box = { x: center.x - Math.floor(width / 2), y: center.y - Math.floor(height / 2), width, height }
  const { x, y } = box, r = x + width, b = y + height
  const cornerX = Math.round(width * (shape === 'round' ? .27 : shape === 'cave' ? .24 : .16))
  const cornerY = Math.round(height * (shape === 'round' ? .27 : shape === 'cave' ? .24 : .16))
  const cut = shape !== 'stone' && shape !== 'open'
  const sides: Record<Direction, PortEdge> = {
    north: [{ x: x + (cut ? cornerX : 0), y }, { x: r - (cut ? cornerX : 0), y }],
    east: [{ x: r, y: y + (cut ? cornerY : 0) }, { x: r, y: b - (cut ? cornerY : 0) }],
    south: [{ x: r - (cut ? cornerX : 0), y: b }, { x: x + (cut ? cornerX : 0), y: b }],
    west: [{ x, y: b - (cut ? cornerY : 0) }, { x, y: y + (cut ? cornerY : 0) }],
  }
  const ring = !cut ? rectangle(box) : (Object.keys(directions) as Direction[]).flatMap((side, i, order) => {
    const [a, b] = sides[side], [c] = sides[order[(i + 1) % order.length]]
    if (shape === 'cut') return [a, b]
    if (shape === 'round') {
      const corner = round({ x: (b.x + c.x) / 2 + directions[side].x * cornerX * .18 + directions[order[(i + 1) % order.length]].x * cornerX * .18,
        y: (b.y + c.y) / 2 + directions[side].y * cornerY * .18 + directions[order[(i + 1) % order.length]].y * cornerY * .18 })
      return [a, b, corner]
    }
    const samples = [between(b, c, .19), between(b, c, .43), between(b, c, .68), between(b, c, .86)]
    return [a, b, ...samples.map((p, index) => {
      const offset = [.035, .13, -.05, .028][(i + index) % 4]
      return round({ x: p.x + (center.x - p.x) * offset, y: p.y + (center.y - p.y) * offset * .8 })
    })]
  })
  const ports = { north: [sides.north], east: [sides.east], south: [sides.south], west: [sides.west] }
  return { input, id, groundId, bounds: box, center, ring, ports, shape, walled }
}

const axis = (side: Direction) => directions[side].x ? 'y' : 'x'
function face(a: PointMm, b: PointMm): Direction {
  const x = b.x - a.x, y = b.y - a.y
  return Math.abs(x) >= Math.abs(y) ? x >= 0 ? 'east' : 'west' : y >= 0 ? 'south' : 'north'
}
function interval({ side, edge }: PortOption, width: number) {
  const key = axis(side), values = edge.map(p => p[key]), padding = Math.ceil(width / 2) + 120
  return [Math.min(...values) + padding, Math.max(...values) - padding] as const
}
function portal(space: ExplorationSpacePlan, option: PortOption, value: number): Portal {
  const key = axis(option.side)
  return { space, ...option, point: { ...option.edge[0], [key]: Math.round(value) } }
}
function removeRedundant(points: PointMm[]): PointMm[] {
  const result: PointMm[] = []
  for (const p of points) {
    if (result.length && same(p, result.at(-1)!)) continue
    const b = result.at(-1), a = result.at(-2)
    if (a && b && continuesStraight(a, b, p)) result.pop()
    result.push(p)
  }
  return result
}
function caveMouthWidth(port: Portal, width: number) {
  if (port.space.shape !== 'cave') return width
  const key = axis(port.side)
  const available = Math.min(...port.edge.map(point => Math.abs(point[key] - port.point[key]))) * 2 - 100
  return Math.round(clamp(available, width, width + Math.min(1100, width * .58)))
}

function naturalTunnelRing(line: PointMm[], widths: number[], from: Portal, to: Portal, collapsed: boolean) {
  const points = [line[0]], profile = [caveMouthWidth(from, widths[0])]
  for (let index = 1; index < line.length; index++) {
    const a = line[index - 1], b = line[index], length = distance(a, b)
    const before = widths[index - 1], after = widths[index]
    const atEnd = index === line.length - 1
    const endWidth = atEnd && !collapsed ? caveMouthWidth(to, after) : after
    // Keep the bends' full miter joins clear before adding lateral pockets.
    if (length >= (line.length === 2 ? 640 : Math.max(before, endWidth) * .85)) {
      const swell = Math.min(870, length * .38, Math.min(before, after) * .45)
      for (const fraction of [.28, .68]) {
        const base = index === 1 ? profile[0] : before
        const contour = base + (endWidth - base) * fraction
        const factor = (fraction === .28) === (index % 2 === 1) ? .26 : 1
        points.push(between(a, b, fraction))
        profile.push(Math.round(contour + (collapsed && before !== after ? 0 : swell * factor)))
      }
    }
    points.push(b)
    profile.push(endWidth)
  }
  return band(points, profile)
}

function tryPassage(input: ExplorationPassage, a: ExplorationSpacePlan, b: ExplorationSpacePlan, width: number,
  start: PortOption, end: PortOption, via: PointMm[], bend: number, natural: boolean, outline?: PointMm[]): ExplorationPassagePlan | undefined {
  const startSide = start.side, endSide = end.side
  const straight = input.kind === 'bridge' || input.kind === 'stairs', groundWidth = width + (input.kind === 'bridge' ? 0 : 520)
  const left = interval(start, groundWidth), right = interval(end, groundWidth)
  if (left[0] > left[1] || right[0] > right[1]) return
  const key = axis(startSide), other = axis(endSide)
  const common = [Math.max(left[0], right[0]), Math.min(left[1], right[1])]
  const aligned = startSide === opposite[endSide] && common[0] <= common[1] && !via.length
  if (straight && !aligned) return
  if (input.alignmentMm !== undefined && (!aligned || input.alignmentMm < common[0] || input.alignmentMm > common[1])) return
  const coordinate = aligned ? input.alignmentMm ?? clamp((a.center[key] + b.center[key]) / 2, common[0], common[1]) : undefined
  const p = portal(a, start, coordinate ?? clamp((via[0] ?? b.center)[key], left[0], left[1]))
  const q = portal(b, end, coordinate ?? clamp((via.at(-1) ?? a.center)[other], right[0], right[1]))
  const delta = { x: q.point.x - p.point.x, y: q.point.y - p.point.y }
  const startFacing = delta.x * directions[startSide].x + delta.y * directions[startSide].y
  const endFacing = -delta.x * directions[endSide].x - delta.y * directions[endSide].y
  if (aligned && (startFacing < 160 || endFacing < 160)) return
  const standardLead = Math.min(1250, Math.max(520, Math.round(groundWidth * .61)))
  const lead = natural ? Math.min(standardLead, Math.max(220, Math.round(Math.min(startFacing, endFacing) * .22))) : standardLead
  const first = toward(p.point, startSide, lead), last = toward(q.point, endSide, lead)
  if (bend && (input.kind !== 'tunnel' || !aligned || input.alignmentMm !== undefined && input.tunnelProfile
    || startFacing <= (natural ? 1.22 : 2.1) * groundWidth)) return
  const middle = mid(p.point, q.point)
  const drift = natural ? Math.min(groundWidth * .42, (startFacing - groundWidth) * .38) : groundWidth * .28
  const crooked = { ...middle, [key]: middle[key] + Math.round(drift * bend) }
  const inner = bend ? [first, crooked, last] : aligned ? [] : [first, ...via, last]
  const centerline = removeRedundant([p.point, ...inner, q.point])
  const entryDepth = Math.round(width * .55) + 160
  const route = removeRedundant([toward(p.point, startSide, -entryDepth), ...centerline, toward(q.point, endSide, -entryDepth)])
  const previous = centerline.at(-2)!, lastPoint = centerline.at(-1)!
  const longTail = distance(previous, lastPoint) > groundWidth * 1.6
  const outlineLine = input.condition === 'collapsed' && longTail
    ? [...centerline.slice(0, -1), between(previous, lastPoint, .45), between(previous, lastPoint, .72), lastPoint] : centerline
  const widthProfile = outlineLine.map((_, i) => {
    if (!i || i === outlineLine.length - 1 || input.kind !== 'tunnel') return groundWidth
    if (input.condition === 'collapsed' && longTail && i >= outlineLine.length - 3) return Math.round(groundWidth * .66)
    return groundWidth + (i % 2 ? 420 : 110)
  })
  const ring = outline ?? (natural ? naturalTunnelRing(outlineLine, widthProfile, p, q, input.condition === 'collapsed') : band(outlineLine, widthProfile))
  if (!polygonValid(ring, false) || !pointInPolygon(route[0], a.ring) || !pointInPolygon(route.at(-1)!, b.ring)
    || polygonsOverlap(ring, a.ring) || polygonsOverlap(ring, b.ring)) return
  if (input.kind === 'stairs' && distance(p.point, q.point) < Math.max(2800, Math.abs(a.input.elevationMm - b.input.elevationMm) * 1.3 + 800)) return
  if (outline || natural && input.condition !== 'collapsed') {
    const walk = polylineBand(route, width, true), support = [a.ring, ring, b.ring]
    if (!polygonValid(walk, false) || !coveredEverywhere(walk, support, at => support.some(area => pointInPolygon(at, area)))) return
  }
  return { input, id: explorationId(input.id), from: p, to: q, centerline, route, width, groundWidth, ring, natural, private: a.input.visibility === 'gm' || b.input.visibility === 'gm' }
}

function portOptions(space: ExplorationSpacePlan, preferred: Direction, fixed?: Direction): PortOption[] {
  const sides = fixed ? [fixed] : [preferred, ...(Object.keys(directions) as Direction[]).filter(side => side !== preferred)]
  return sides.flatMap(side => space.ports[side].map(edge => ({ side, edge })))
}

export function planExploration(recipe: ExplorationRecipe, bounds: BoundsMm) {
  const within = ({ x, y }: PointMm) => x >= bounds.x && y >= bounds.y && x <= bounds.x + bounds.width && y <= bounds.y + bounds.height
  const spaces = new Map(recipe.spaces.map(input => [input.id, spacePlan(input, bounds)]))
  const occupied: { id: string; ring: PointMm[] }[] = []
  for (const space of spaces.values()) {
    const clearance = space.walled ? 400 : 0
    if (!space.ring.every(p => within(p) && p.x >= bounds.x + clearance && p.y >= bounds.y + clearance
      && p.x <= bounds.x + bounds.width - clearance && p.y <= bounds.y + bounds.height - clearance)) {
      throw explorationFailure(`「${space.input.name}」的轮廓或墙体超出画布，请移动中心或改尺寸。`)
    }
    const other = occupied.find(row => polygonsOverlap(row.ring, space.ring))
    if (other) throw explorationFailure(`「${space.input.name}」与「${other.id}」的地面重叠，请移开或缩小一个空间。`)
    occupied.push({ id: space.input.name, ring: space.ring })
  }
  const channels = recipe.channels.map(input => {
    const points = input.points.map(p => worldPoint(p, bounds)), ring = band(points, input.points.map(p => p.widthMm ?? input.widthMm))
    if (!polygonValid(ring, false) || !ring.every(within)) throw explorationFailure(`水道「${input.id}」边缘自交或超出画布，请调整折点、净宽或端点。`)
    const hit = occupied.find(row => polygonsOverlap(row.ring, ring))
    if (hit) throw explorationFailure(`水道「${input.id}」与「${hit.id}」重叠，留出河岸或渠沿后再接桥。`)
    occupied.push({ id: input.id, ring })
    return { input, points, ring, id: explorationId(input.id) }
  })
  const passages: ExplorationPassagePlan[] = []
  const isPrivate = (input: ExplorationPassage) => [input.from, input.to].some(id => spaces.get(id)!.input.visibility === 'gm')
  const ordered = [...recipe.passages].sort((a, b) => Number(isPrivate(a)) - Number(isPrivate(b)))
  for (const input of ordered) {
    const a = spaces.get(input.from)!, b = spaces.get(input.to)!, via = input.via.map(p => worldPoint(p, bounds))
    const outline = input.outlineMm && authoredRing(input.outlineMm, bounds)
    if (outline && (!polygonValid(outline, false) || !outline.every(within))) {
      throw explorationFailure(`通路「${input.id}」的自定边界须位于画布内，且不得自交。`)
    }
    const privateRoute = isPrivate(input)
    const start = face(a.center, via[0] ?? b.center), end = face(b.center, via.at(-1) ?? a.center)
    const width = input.widthMm ?? corridors[input.kind]
    const profiles = !outline && input.tunnelProfile === 'natural' ? [true, false] : [false]
    let found: ExplorationPassagePlan | undefined
    search: for (const from of portOptions(a, start, input.fromSide)) {
      for (const to of portOptions(b, end, input.toSide)) for (const natural of profiles) for (const bend of outline ? [0] : [1, -1, 0]) {
        const candidate = tryPassage(input, a, b, width, from, to, via, bend, natural, outline)
        if (!candidate || !candidate.ring.every(within)) continue
        if ([...spaces.values()].some(row => row !== a && row !== b && (privateRoute || row.input.visibility === 'public') && polygonsOverlap(row.ring, candidate.ring))) continue
        if (passages.some(row => polygonsOverlap(row.ring, candidate.ring))) continue
        const water = channels.some(row => polygonsOverlap(row.ring, candidate.ring))
        if (water !== (input.kind === 'bridge')) continue
        if (input.kind === 'bridge' && (a.walled || b.walled)) continue
        if (input.condition === 'secret' && ![a, b].some(row => row.walled && row.input.visibility === 'public')) continue
        found = candidate
        break search
      }
    }
    if (!found) throw explorationFailure(`通路「${input.id}」无法在「${a.input.name}」与「${b.input.name}」之间留出 ${width / 1000} 米净宽。检查出入侧、转折点和相邻空间。桥两端需要接无墙地面并跨过水道。`)
    passages.push(found)
  }
  if (passages.some(row => !row.private && [...spaces.values()].some(space => space.input.visibility === 'gm' && polygonsOverlap(space.ring, row.ring)))) {
    throw explorationFailure('主持人空间侵入一条公开通路，请移动秘密空间。')
  }
  return { spaces: [...spaces.values()], passages, channels }
}
