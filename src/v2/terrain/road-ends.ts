import { pointInPolygonMm, type PathV2, type PointMm, type WorldViewV2 } from '@sceneweave/core'

interface PlanDirection { x: number; y: number }

interface RoadLanding {
  bridge?: boolean
  centerMm: PointMm
  inward: PlanDirection
  halfWidthMm: number
  elevationMm: number
  overlapMm: number
}

export interface RoadJoinMm {
  centerMm: PointMm
  across: PlanDirection
  halfWidthMm: number
}

interface PathEnd { centerMm: PointMm; outward: PlanDirection; across: PlanDirection }
interface RoadEnd extends PathEnd { join?: RoadJoinMm }
interface RoadEndSection extends RoadJoinMm { travelMm: number }

export const roadEdgeWidthMm = 43

function addScaled(point: PointMm, direction: PlanDirection, distance: number): PointMm {
  return { x: point.x + direction.x * distance, y: point.y + direction.y * distance }
}

function unit(dx: number, dy: number): PlanDirection {
  const length = Math.hypot(dx, dy)
  return { x: dx / length, y: dy / length }
}

function pathEnds(path: PathV2): [PathEnd, PathEnd] | undefined {
  if (path.widthMm <= 0 || path.centerlineMm.length < 2) return
  const first = path.centerlineMm[0], last = path.centerlineMm[path.centerlineMm.length - 1]
  const second = path.centerlineMm.find(point => point.x !== first.x || point.y !== first.y)
  const penultimate = path.centerlineMm.findLast(point => point.x !== last.x || point.y !== last.y)
  if (!second || !penultimate) return
  const start = unit(first.x - second.x, first.y - second.y), end = unit(last.x - penultimate.x, last.y - penultimate.y)
  return [
    { centerMm: first, outward: start, across: { x: start.y, y: -start.x } },
    { centerMm: last, outward: end, across: { x: -end.y, y: end.x } },
  ]
}

export function roadLandingsMm(view: WorldViewV2, bridges: readonly PathV2[] = view.paths): RoadLanding[] {
  const landings: RoadLanding[] = []
  const rooms = new Map(view.rooms.map(room => [room.id, room.polygonMm]))
  for (const wall of view.walls) {
    if (!wall.openings.length || wall.roomIds.length > 1 || wall.thicknessMm <= 0) continue
    const dx = wall.endMm.x - wall.startMm.x, dy = wall.endMm.y - wall.startMm.y
    const length = Math.hypot(dx, dy)
    if (length <= 1) continue
    const along = { x: dx / length, y: dy / length }
    const room = rooms.get(wall.roomIds[0])
    const halfThickness = wall.thicknessMm / 2
    for (const opening of wall.openings) {
      if (opening.kind !== 'door' || (view.audience === 'player' && opening.secret && !opening.revealed)) continue
      const from = Math.max(0, opening.centerOffsetMm - opening.widthMm / 2)
      const to = Math.min(length, opening.centerOffsetMm + opening.widthMm / 2)
      const width = to - from
      const height = Math.min(opening.heightMm, wall.heightMm - opening.sillMm)
      if (width <= 1 || height <= 1) continue
      const trim = Math.min(73, width * 0.14, height * 0.14)
      const threshold = addScaled(wall.startMm, along, (from + to) / 2)
      for (const side of [-1, 1]) {
        const outward = { x: -along.y * side, y: along.x * side }
        if (room && pointInPolygonMm(addScaled(threshold, outward, halfThickness + 20), room)) continue
        landings.push({ centerMm: addScaled(threshold, outward, halfThickness), inward: { x: -outward.x, y: -outward.y },
          halfWidthMm: width / 2 - trim, elevationMm: wall.elevationMm + opening.sillMm, overlapMm: halfThickness + 14 })
      }
    }
  }
  for (const bridge of bridges) {
    if (bridge.kind !== 'bridge') continue
    const ends = pathEnds(bridge)
    if (!ends) continue
    // The bridge's entrance is 77% of the deck width at the foot of each ramp.
    const halfWidthMm = bridge.widthMm * 0.77 / 2
    for (const { centerMm, outward } of ends) {
      landings.push({ bridge: true, centerMm, inward: { x: -outward.x, y: -outward.y }, halfWidthMm, elevationMm: bridge.elevationMm, overlapMm: 12 })
    }
  }
  return landings
}

export function projectRoadEndsMm(path: PathV2, landings: readonly RoadLanding[]): [RoadEnd, RoadEnd] | undefined {
  const ends = pathEnds(path)
  if (!ends) return
  const halfWidth = path.widthMm / 2
  function project(end: PathEnd, sign: number): RoadEnd {
    let join: RoadJoinMm | undefined
    let score = Infinity
    for (const landing of landings) {
      if (Math.abs(landing.elevationMm - path.elevationMm) > 120) continue
      const { inward, centerMm, halfWidthMm, overlapMm } = landing
      const facing = end.outward.x * inward.x + end.outward.y * inward.y
      if (facing < 0.86) continue
      const dx = centerMm.x - end.centerMm.x, dy = centerMm.y - end.centerMm.y
      const gap = (dx * inward.x + dy * inward.y) / facing
      if (gap < 0 || gap > halfWidth + roadEdgeWidthMm + 4) continue
      const across = { x: -inward.y, y: inward.x }
      const offset = (end.outward.x * gap - dx) * across.x + (end.outward.y * gap - dy) * across.y
      // A road passing a corner of an opening or ramp keeps its round end.
      if (Math.abs(offset) > Math.min(halfWidth, halfWidthMm) * 0.45) continue
      const cost = gap + Math.abs(offset) + (1 - facing) * halfWidth
      if (cost >= score) continue
      score = cost
      join = { centerMm: addScaled(addScaled(centerMm, across, offset), inward, overlapMm),
        across: { x: across.x * sign, y: across.y * sign }, halfWidthMm: halfWidthMm - Math.abs(offset) }
    }
    return { ...end, join }
  }
  return [project(ends[0], -1), project(ends[1], 1)]
}

/** Cross sections from the authored end out to the round tip or the receiving landing. */
export function roadEndSectionsMm({ centerMm, outward, across, join }: RoadEnd, halfWidthMm: number, spacingMm: number): RoadEndSection[] {
  if (join) {
    const dx = join.centerMm.x - centerMm.x, dy = join.centerMm.y - centerMm.y
    const travel = Math.hypot(dx, dy), steps = Math.min(64, Math.max(1, Math.ceil(travel / spacingMm)))
    const toWidth = Math.min(halfWidthMm, join.halfWidthMm)
    return Array.from({ length: steps }, (_, i) => {
      const t = (i + 1) / steps
      return { centerMm: { x: centerMm.x + dx * t, y: centerMm.y + dy * t }, travelMm: travel * t,
        across: unit(across.x + (join.across.x - across.x) * t, across.y + (join.across.y - across.y) * t),
        halfWidthMm: halfWidthMm + (toWidth - halfWidthMm) * t }
    })
  }
  const steps = 12
  return Array.from({ length: steps }, (_, i) => {
    const angle = (i + 1) / steps * Math.PI / 2
    const travelMm = halfWidthMm * Math.sin(angle)
    return { centerMm: addScaled(centerMm, outward, travelMm), across, travelMm,
      halfWidthMm: i + 1 === steps ? 0 : halfWidthMm * Math.cos(angle) }
  })
}

export function roadEndFootprintsMm(view: WorldViewV2): PointMm[][] {
  const roads = view.paths.filter(path => path.kind === 'road')
  if (!roads.length) return []
  const landings = roadLandingsMm(view)
  const spacing = Math.min(230, (view.floor.heightfield?.cellSizeMm ?? 1000) / 2)
  return roads.flatMap(path => {
    const ends = projectRoadEndsMm(path, landings)
    if (!ends) return []
    const halfWidthMm = path.widthMm / 2 + roadEdgeWidthMm
    return ends.map(end => {
      const sections = [{ ...end, halfWidthMm }, ...roadEndSectionsMm(end, halfWidthMm, spacing)]
      const edge = ({ centerMm, across, halfWidthMm }: RoadJoinMm, side: number) => addScaled(centerMm, across, halfWidthMm * side)
      return [...sections.map(section => edge(section, 1)), ...sections.toReversed().filter(section => section.halfWidthMm > 0).map(section => edge(section, -1))]
    })
  })
}
