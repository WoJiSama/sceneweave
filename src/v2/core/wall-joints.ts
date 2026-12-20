import { isSimplePolylineMm, roundPointMm } from './drawing.js'
import { sameJsonValue } from './safe-json.js'
import { distancePointToSegmentMm, resizeWallWithOpenings, wallLengthMm } from './topology.js'
import type { Id, OpeningV2, PointMm, WallV2 } from './world.js'

export type WallJointEnd = 'start' | 'end'

type WallJointResult = { walls: WallV2[]; changedPoints?: PointMm[] } | { error: string }

const MIN_LENGTH_MM = 200
const ENDPOINT_TOLERANCE_MM = 1e-6

const at = (wall: WallV2, end: WallJointEnd) => end === 'start' ? wall.startMm : wall.endMm
const otherEnd = (end: WallJointEnd): WallJointEnd => end === 'start' ? 'end' : 'start'
const samePoint = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
const standalone = (wall: WallV2) => !wall.roomIds.length && wall.buildingId === undefined
const invalidWall = { error: '只可编辑独立围墙的拐点' }
const invalidEnd = { error: '围墙端点无效' }
const shortOrCrowded = { error: '围墙每段至少 200 毫米，且须完整容纳现有门窗' }

function samePlane(a: WallV2, b: WallV2): boolean {
  return a.floorId === b.floorId && a.elevationMm === b.elevationMm
}

function sameSegment(a: PointMm, b: PointMm, wall: WallV2): boolean {
  return (samePoint(wall.startMm, a) && samePoint(wall.endMm, b))
    || (samePoint(wall.endMm, a) && samePoint(wall.startMm, b))
}

function connectedEnds(walls: readonly WallV2[], target: WallV2, joint: PointMm) {
  return walls.flatMap(wall => {
    if (!samePlane(wall, target)) return []
    const end: WallJointEnd | undefined = samePoint(wall.startMm, joint) ? 'start'
      : samePoint(wall.endMm, joint) ? 'end' : undefined
    return end ? [{ wall, end, far: at(wall, otherEnd(end)) }] : []
  })
}

function openingFits(opening: OpeningV2, length: number): boolean {
  return opening.centerOffsetMm - opening.widthMm / 2 >= -ENDPOINT_TOLERANCE_MM
    && opening.centerOffsetMm + opening.widthMm / 2 <= length + ENDPOINT_TOLERANCE_MM
}

function openingWorldPoint(wall: WallV2, opening: OpeningV2): PointMm {
  const t = opening.centerOffsetMm / wallLengthMm(wall)
  return { x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * t, y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * t }
}

function moveOpening(opening: OpeningV2, from: WallV2, to: WallV2, reverse = false): OpeningV2 {
  const length = wallLengthMm(to)
  const point = openingWorldPoint(from, opening)
  const offset = ((point.x - to.startMm.x) * (to.endMm.x - to.startMm.x) + (point.y - to.startMm.y) * (to.endMm.y - to.startMm.y)) / length
  return {
    ...opening, wallId: to.id, centerOffsetMm: offset,
    ...(reverse && opening.hingeSide && { hingeSide: opening.hingeSide === 'left' ? 'right' : 'left' }),
  }
}

function validOpeningLayout(openings: readonly OpeningV2[], length: number): boolean {
  const ordered = openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm)
  let last = 0
  for (const opening of ordered) {
    const half = opening.widthMm / 2
    if (!openingFits(opening, length) || opening.centerOffsetMm - half < last - ENDPOINT_TOLERANCE_MM) return false
    last = opening.centerOffsetMm + half
  }
  return true
}

function stabilizeEndpointOpening(opening: OpeningV2, length: number): OpeningV2 {
  const half = opening.widthMm / 2
  const centerOffsetMm = Math.max(half, Math.min(length - half, opening.centerOffsetMm))
  return centerOffsetMm === opening.centerOffsetMm ? opening : { ...opening, centerOffsetMm }
}

export function insertWallJoint(
  walls: readonly WallV2[], wall: WallV2, pointMm: PointMm, allocate: (kind: string) => Id,
): WallJointResult {
  if (!standalone(wall)) return invalidWall
  if (wall.pinnedRelationKeys?.length) return { error: '请先取消固定的围墙空间关系，再插入拐点' }
  const { projectedMm: joint } = distancePointToSegmentMm(roundPointMm(pointMm), wall.startMm, wall.endMm)
  const { offsetMm: cut } = distancePointToSegmentMm(joint, wall.startMm, wall.endMm)
  const first = { ...wall, endMm: joint, openings: [] as OpeningV2[] }
  const second = { ...wall, id: allocate('wall'), startMm: joint, openings: [] as OpeningV2[] }
  const firstLength = wallLengthMm(first), secondLength = wallLengthMm(second)
  if (firstLength < MIN_LENGTH_MM || secondLength < MIN_LENGTH_MM) return shortOrCrowded
  for (const opening of wall.openings) {
    const half = opening.widthMm / 2
    if (cut > opening.centerOffsetMm - half + ENDPOINT_TOLERANCE_MM
      && cut < opening.centerOffsetMm + half - ENDPOINT_TOLERANCE_MM) return shortOrCrowded
    const piece = opening.centerOffsetMm <= cut ? first : second
    const length = piece === first ? firstLength : secondLength
    const moved = moveOpening(opening, wall, piece)
    const left = moved.centerOffsetMm - half, right = moved.centerOffsetMm + half
    // Rounding a diagonal wall point can displace its projection by under 1 mm.
    if (moved.widthMm > length + ENDPOINT_TOLERANCE_MM || left < -1 || right > length + 1) return shortOrCrowded
    piece.openings.push(stabilizeEndpointOpening(moved, length))
  }
  if (!validOpeningLayout(first.openings, firstLength) || !validOpeningLayout(second.openings, secondLength)) return shortOrCrowded
  return { walls: walls.flatMap(candidate => candidate.id === wall.id ? [first, second] : [candidate]), changedPoints: [joint] }
}

export function moveWallJoint(
  walls: readonly WallV2[], wall: WallV2, end: WallJointEnd, pointMm: PointMm,
): WallJointResult {
  if (!standalone(wall)) return invalidWall
  if (end !== 'start' && end !== 'end') return invalidEnd
  const joint = at(wall, end)
  const point = roundPointMm(pointMm)
  if (samePoint(point, joint)) return { error: '拐点位置没有变化' }
  const connected = connectedEnds(walls, wall, joint)
  if (connected.some(({ wall }) => !standalone(wall))) return invalidWall
  for (const [index, a] of connected.entries()) {
    if (connected.slice(index + 1).some(b => !isSimplePolylineMm([a.far, point, b.far]))) {
      return { error: '移动拐点会产生折返或重叠墙段' }
    }
  }
  const replacements = new Map<Id, WallV2>()
  const connectedIds = new Set(connected.map(item => item.wall.id))
  for (const { wall, end, far } of connected) {
    const exactOverlap = walls.some(other => samePlane(wall, other) && !connectedIds.has(other.id) && sameSegment(point, far, other))
    if (exactOverlap) return { error: '移动拐点会产生重叠墙段' }
    const resized = resizeWallWithOpenings(wall, end === 'start' ? point : far, end === 'end' ? point : far, MIN_LENGTH_MM)
    if (!resized) return shortOrCrowded
    replacements.set(wall.id, resized)
  }
  return { walls: walls.map(candidate => replacements.get(candidate.id) ?? candidate), changedPoints: [point] }
}

function wallFinish({ id: _id, startMm: _a, endMm: _b, openings: _openings, pinnedRelationKeys: _pinned, ...finish }: WallV2) {
  return finish
}

export function removeWallJoint(walls: readonly WallV2[], wall: WallV2, end: WallJointEnd): WallJointResult {
  if (!standalone(wall)) return invalidWall
  if (end !== 'start' && end !== 'end') return invalidEnd
  const joint = at(wall, end)
  const connected = connectedEnds(walls, wall, joint)
  if (connected.length !== 2 || connected.some(({ wall }) => !standalone(wall))) {
    return { error: '只可合并由两段独立围墙连接的拐点' }
  }
  const neighbour = connected.find(item => item.wall.id !== wall.id)!
  if (!sameJsonValue(wallFinish(wall), wallFinish(neighbour.wall))) {
    return { error: '两段围墙须使用相同的图层、尺寸、材料和通行设置' }
  }
  if (neighbour.wall.pinnedRelationKeys?.length) return { error: '请先取消固定的围墙空间关系，再合并墙段' }
  const merged: WallV2 = { ...wall,
    startMm: end === 'start' ? neighbour.far : wall.startMm,
    endMm: end === 'end' ? neighbour.far : wall.endMm,
    openings: [],
  }
  const length = wallLengthMm(merged)
  if (length < MIN_LENGTH_MM) return shortOrCrowded
  if (walls.some(other => other.id !== wall.id && other.id !== neighbour.wall.id && samePlane(wall, other)
    && sameSegment(merged.startMm, merged.endMm, other))) {
    return { error: '合并拐点会产生重叠墙段' }
  }
  const reverseNeighbour = neighbour.end === end
  merged.openings = [
    ...wall.openings.map(opening => moveOpening(opening, wall, merged)),
    ...neighbour.wall.openings.map(opening => moveOpening(opening, neighbour.wall, merged, reverseNeighbour)),
  ]
  if (!validOpeningLayout(merged.openings, length)) return shortOrCrowded
  merged.openings = merged.openings.map(opening => stabilizeEndpointOpening(opening, length))
  return { walls: walls.flatMap(candidate => candidate.id === wall.id ? [merged] : candidate.id === neighbour.wall.id ? [] : [candidate]) }
}
