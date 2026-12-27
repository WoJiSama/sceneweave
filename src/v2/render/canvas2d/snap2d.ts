import { hexCellCenterMm, measurePathDeckMm, propRotationAxes } from '@sceneweave/core'
import type { Id, PointMm, PropV2, TacticalGridV2, TokenFootprintV2, WorldViewV2 } from '@sceneweave/core'
import type { OnionSkinConfig2D } from './onion-skin2d.js'
import { queryPaths, queryRooms, queryWalls, visibleLayerView2D } from './renderer2d.js'
import { pointBounds, spatialQuery } from './spatial-index2d.js'

export type SnapMode2D = 'smart' | 'grid' | 'free'
type GuideSegment = readonly [PointMm, PointMm]

export interface SnapGuide2D {
  kind?: 'grid' | 'endpoint' | 'edge' | 'midpoint' | 'align' | 'spacing' | 'wall' | 'angle' | 'close' | 'shared'
  pointMm: PointMm
  fromMm?: PointMm
  segments?: readonly GuideSegment[]
  invalid?: boolean
  referenceLabel?: string
}

export function integerPoint(pt: PointMm): PointMm {
  return { x: Math.round(pt.x) + 0, y: Math.round(pt.y) + 0 }
}

export function snapPointMm(pt: PointMm, stepMm: number, originMm: PointMm = { x: 0, y: 0 }): PointMm {
  if (!Number.isFinite(stepMm) || stepMm <= 0) return integerPoint(pt)
  return integerPoint({
    x: originMm.x + Math.round((pt.x - originMm.x) / stepMm) * stepMm,
    y: originMm.y + Math.round((pt.y - originMm.y) / stepMm) * stepMm,
  })
}

export function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** Follow the actual board only when explicitly selected. Fixed editing increments remain orthogonal. */
export function snapToBoardMm(pt: PointMm, grid: TacticalGridV2, footprint?: TokenFootprintV2): PointMm {
  const { originMm, sizeMm, kind } = grid
  if (kind === 'none') return integerPoint(pt)
  if (kind === 'square') {
    if (!footprint) return snapPointMm(pt, sizeMm, originMm)
    // An even number of cells straddles a grid line, an odd number straddles a cell center.
    return snapPointMm(pt, sizeMm, {
      x: originMm.x + (footprint.mode === 'cells' && footprint.columns % 2 === 0 ? 0 : sizeMm / 2),
      y: originMm.y + (footprint.mode === 'cells' && footprint.rows % 2 === 0 ? 0 : sizeMm / 2),
    })
  }
  const row = (pt.y - originMm.y) / (sizeMm * Math.sqrt(3) / 2)
  const nearestInRow = (r: number) => hexCellCenterMm(grid, Math.round((pt.x - originMm.x) / sizeMm - r / 2), r)
  const a = nearestInRow(Math.floor(row)), b = nearestInRow(Math.ceil(row))
  return integerPoint(distance(pt, a) <= distance(pt, b) ? a : b)
}

export function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

export function projectToSegment(pt: PointMm, a: PointMm, b: PointMm) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  if (!length) return null
  const ux = dx / length
  const uy = dy / length
  const x = pt.x - a.x
  const y = pt.y - a.y
  const along = x * ux + y * uy
  const offset = Math.max(0, Math.min(length, along))
  const across = x * -uy + y * ux
  return { along, across, offset, length, point: { x: a.x + offset * ux, y: a.y + offset * uy } }
}

export function snapToleranceMm(zoomPxPerM: number): number {
  return Math.min(460, 9000 / zoomPxPerM)
}

export interface StructureSnap2D {
  kind: 'room' | 'wall'
  rectangularRoom?: boolean
  ignoreWallId?: Id
  ignoreRoomId?: Id
}

export interface DirectionLock2D { from: PointMm; toward: PointMm }

export function structureSnap2D(view: WorldViewV2, raw: PointMm, gridPoint: PointMm, config: StructureSnap2D,
  toleranceMm: number, endpoints: boolean, edges: boolean, lock?: DirectionLock2D,
  reference?: OnionSkinConfig2D | null): SnapGuide2D | undefined {
  const dx = lock ? Math.sign(lock.toward.x - lock.from.x) : 0
  const dy = lock ? Math.sign(lock.toward.y - lock.from.y) : 0
  let best: { score: number; guide: SnapGuide2D } | undefined
  const cursorBounds = pointBounds(raw)
  function consider(kind: 'endpoint' | 'midpoint' | 'edge', pos: PointMm, segments?: readonly GuideSegment[], referenceLabel?: string): boolean {
    const pointMm = integerPoint(pos)
    const separation = distance(raw, pointMm)
    if (separation > toleranceMm) return false
    if (lock && (dx || dy)) {
      const x = pointMm.x - lock.from.x, y = pointMm.y - lock.from.y
      if (samePoint(pointMm, lock.from) || dx * y !== dy * x || dx * x + dy * y < 0) return false
    }
    // Keep point targets easy to acquire when similarly close to an edge.
    // Slightly favor current-floor geometry over cross-floor reference targets when tied.
    const bias = kind === 'endpoint' ? 0.35 : kind === 'midpoint' ? 0.18 : 0
    const refPenalty = referenceLabel ? 0.04 * toleranceMm : 0
    const score = separation - bias * toleranceMm + refPenalty
    if (!best || score < best.score) {
      const guide: SnapGuide2D = referenceLabel ? { kind, pointMm, segments, referenceLabel } : { kind, pointMm, segments }
      best = { score, guide }
    }
    return true
  }

  function segment(a: PointMm, b: PointMm, referenceLabel?: string) {
    if (endpoints) {
      consider('endpoint', a, undefined, referenceLabel)
      consider('endpoint', b, undefined, referenceLabel)
    }
    if (!edges) return
    const projection = projectToSegment(raw, a, b)
    if (!projection || distance(raw, projection.point) > toleranceMm) return
    const target = [[a, b]] as const
    consider('midpoint', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, target, referenceLabel)

    // With Shift held, the relevant edge point is the intersection with the locked direction.
    const ex = b.x - a.x, ey = b.y - a.y
    const cross = dx * ey - dy * ex
    if (lock && cross) {
      const x = a.x - lock.from.x, y = a.y - lock.from.y
      const alongRay = (x * ey - y * ex) / cross
      const alongEdge = (x * dy - y * dx) / cross
      if (alongRay > 0 && alongEdge > 0 && alongEdge < 1) {
        const steps = Math.round(alongRay)
        consider('edge', { x: lock.from.x + steps * dx, y: lock.from.y + steps * dy }, target, referenceLabel)
      }
      return
    }
    if (projection.along <= 0 || projection.along >= projection.length) return

    // Keep the other axis on the editing grid when it fits the interior of a straight room edge.
    if (config.rectangularRoom && (a.x === b.x || a.y === b.y)) {
      const onGrid = a.x === b.x ? { x: a.x, y: gridPoint.y } : { x: gridPoint.x, y: a.y }
      const aligned = projectToSegment(onGrid, a, b)
      if (aligned && aligned.along > 0 && aligned.along < aligned.length && consider('edge', onGrid, target, referenceLabel)) {
        return
      }
    }
    consider('edge', projection.point, target, referenceLabel)
  }

  for (const wall of queryWalls(view.walls, cursorBounds, toleranceMm)) {
    if (wall.id === config.ignoreWallId || (config.ignoreRoomId !== undefined && wall.roomIds.length === 1
      && wall.roomIds[0] === config.ignoreRoomId)) continue
    segment(wall.startMm, wall.endMm)
  }
  if (config.kind === 'room') for (const room of queryRooms(view.rooms, cursorBounds, toleranceMm)) {
    if (room.id === config.ignoreRoomId) continue
    for (const [i, point] of room.polygonMm.entries()) segment(point, room.polygonMm[(i + 1) % room.polygonMm.length])
  }
  if (reference) {
    const refView = visibleLayerView2D(reference.view)
    const refLabel = reference.label
    for (const wall of queryWalls(refView.walls, cursorBounds, toleranceMm)) {
      segment(wall.startMm, wall.endMm, refLabel)
    }
    for (const room of queryRooms(refView.rooms, cursorBounds, toleranceMm)) {
      for (const [i, point] of room.polygonMm.entries()) {
        segment(point, room.polygonMm[(i + 1) % room.polygonMm.length], refLabel)
      }
    }
    for (const path of queryPaths(refView.paths, cursorBounds, toleranceMm)) {
      if (path.kind !== 'stairs' && path.kind !== 'ramp') continue
      const deck = measurePathDeckMm(path)
      if (deck && deck.corners.length >= 2) {
        for (let i = 1; i < deck.corners.length; i++) {
          const s = deck.corners[i - 1], e = deck.corners[i]
          segment(s.left, e.left, refLabel)
          segment(e.left, e.right, refLabel)
          segment(e.right, s.right, refLabel)
          segment(s.right, s.left, refLabel)
        }
      } else {
        for (let i = 1; i < path.centerlineMm.length; i++) {
          segment(path.centerlineMm[i - 1], path.centerlineMm[i], refLabel)
        }
      }
    }
  }
  return best?.guide
}

export type PropSnap2D = Pick<PropV2, 'sizeMm' | 'scale' | 'rotationDeg' | 'token'>
const queryPropAlignment = spatialQuery<PropV2>(prop => pointBounds(prop.positionMm,
  (prop.sizeMm.width + prop.sizeMm.depth) * (prop.scale ?? 1)))
type Axis = keyof PointMm
type AxisGuide = {
  kind: 'align' | 'midpoint' | 'spacing'
  value: number
  segments: (point: PointMm) => GuideSegment[]
}

function footprintHalfSize(prop: PropSnap2D): PointMm {
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  const width = prop.sizeMm.width * (prop.scale ?? 1) / 2
  const depth = prop.sizeMm.depth * (prop.scale ?? 1) / 2
  return { x: Math.abs(cos) * width + Math.abs(sin) * depth, y: Math.abs(sin) * width + Math.abs(cos) * depth }
}

export function propSnap2D(view: WorldViewV2, raw: PointMm, prop: PropSnap2D, zoomPxPerM: number,
  toleranceMm: number, ignored?: { has(id: Id): boolean }): SnapGuide2D | undefined {
  const reach = Math.min(6000, 320000 / zoomPxPerM)
  const moving = footprintHalfSize(prop)
  const neighbors = queryPropAlignment(view.props, pointBounds(raw), reach).flatMap(p => {
    if (ignored?.has(p.id) || distance(raw, p.positionMm) > reach + (p.sizeMm.width + p.sizeMm.depth) * (p.scale ?? 1)) return []
    return [{ center: p.positionMm, half: footprintHalfSize(p) }]
  })
  function guideFor(axis: Axis, across: Axis): AxisGuide | undefined {
    let alignment: AxisGuide | undefined
    let spacing: AxisGuide | undefined
    const separation = (value: number) => Math.abs(raw[axis] - value)
    function pointOnAxis(value: number, position: PointMm): PointMm {
      return { ...position, [axis]: value }
    }
    for (const { center, half } of neighbors) for (const side of [0, -1, 1]) {
      const edge = center[axis] + side * half[axis]
      const value = Math.round(edge - side * moving[axis])
      if (separation(value) <= toleranceMm && (!alignment || separation(value) < separation(alignment.value))) {
        alignment = { kind: 'align', value, segments: point => [[pointOnAxis(edge, center), pointOnAxis(edge, point)]] }
      }
    }
    const lane = neighbors.filter(({ center }) => Math.abs(center[across] - raw[across]) <= toleranceMm)
      .sort((a, b) => a.center[axis] - b.center[axis])
    function consider(kind: 'spacing' | 'midpoint', value: number, segments: AxisGuide['segments']) {
      value = Math.round(value)
      if (separation(value) <= toleranceMm && (!spacing || separation(value) < separation(spacing.value))) {
        spacing = { kind, value, segments }
      }
    }
    for (let i = 1; i < lane.length; i++) {
      const a = lane[i - 1], b = lane[i]
      const from = a.center[axis] + a.half[axis], to = b.center[axis] - b.half[axis]
      const gap = to - from
      if (gap <= 0 || Math.abs(a.center[across] - b.center[across]) > toleranceMm) continue
      const start = a.center[axis] - a.half[axis], end = b.center[axis] + b.half[axis]
      const half = moving[axis]
      const sample: GuideSegment = [pointOnAxis(from, a.center), pointOnAxis(to, a.center)]
      if (gap >= 2 * half) consider('midpoint', (from + to) / 2, point => [
        [pointOnAxis(from, point), pointOnAxis(point[axis] - half, point)],
        [pointOnAxis(point[axis] + half, point), pointOnAxis(to, point)],
      ])
      consider('spacing', start - gap - half, point => [sample, [pointOnAxis(point[axis] + half, point), pointOnAxis(start, point)]])
      consider('spacing', end + gap + half, point => [sample, [pointOnAxis(end, point), pointOnAxis(point[axis] - half, point)]])
    }
    return spacing ?? alignment
  }

  let x = guideFor('x', 'y'), y = guideFor('y', 'x')
  if (x && y && distance(raw, { x: x.value, y: y.value }) > toleranceMm) {
    if (x.kind !== 'align' || (y.kind === 'align' && Math.abs(x.value - raw.x) <= Math.abs(y.value - raw.y))) y = undefined
    else x = undefined
  }
  if (!x && !y) return
  const pointMm = integerPoint({ x: x?.value ?? raw.x, y: y?.value ?? raw.y })
  const kind = x?.kind === 'align' ? y?.kind ?? x.kind : x?.kind ?? y?.kind
  return { kind, pointMm, segments: [...(x?.segments(pointMm) ?? []), ...(y?.segments(pointMm) ?? [])] }
}
