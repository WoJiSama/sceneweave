import { distanceToSegment } from '../../../shared/geometry/geometry.js'
import type { PointMm } from '../../../shared/model/scene.js'
import type { ProjectedConnection, ProjectedSurface, ProjectedTerrainEdge } from '../../../shared/projection/types.js'
import { naturalEdgeSection } from '../../../shared/visual/natural-edge-profile.js'

const mix = (a: number, b: number, t: number) => a + (b - a) * t

function isWaterfallLip(edge: ProjectedTerrainEdge) {
  return edge.kind === 'cliff' && edge.naturalFinish?.form === 'waterfall' && edge.neighborAreaId !== null
    && edge.elevationMm !== edge.neighborElevationMm && (edge.start.x !== edge.end.x || edge.start.y !== edge.end.y)
}

/** A graded bank can change which side is higher partway along one edge. Only
 * a pair of projected water planes supplies a single receiver for the whole lip. */
export function usesSharedWaterfallSection(edge: ProjectedTerrainEdge, source?: ProjectedSurface, neighbor?: ProjectedSurface) {
  if (!isWaterfallLip(edge) || !source?.waterSurface || !neighbor?.waterSurface
    || source.relief || neighbor.relief || source.bridgeSupport || neighbor.bridgeSupport
    || source.id !== edge.sourceAreaId || neighbor.id !== edge.neighborAreaId || source.regionsMm?.length === 0 || neighbor.regionsMm?.length === 0
    || source.elevationMm !== edge.elevationMm || neighbor.elevationMm !== edge.neighborElevationMm) return false
  const receiver = source.elevationMm < neighbor.elevationMm ? source : neighbor
  return receiver.waterSurface?.flow === 'mountain-stream-v2'
}

/** Orient the whole lip with the receiving water on its left, independent of
 * which of the two areas owns the projected edge. Used for both paint and UVs. */
export function waterfallFrame(edge: ProjectedTerrainEdge) {
  const lowSource = edge.elevationMm < edge.neighborElevationMm
  const a = lowSource ? edge.start : edge.end, b = lowSource ? edge.end : edge.start
  const lengthMm = Math.hypot(b.x - a.x, b.y - a.y)
  const tangent = { x: (b.x - a.x) / lengthMm, y: (b.y - a.y) / lengthMm }
  const normal = { x: -tangent.y, y: tangent.x }
  const station = (p: PointMm) => ((p.x - a.x) * tangent.x + (p.y - a.y) * tangent.y) / lengthMm
  const lip = (u: number) => ({ x: mix(a.x, b.x, u), y: mix(a.y, b.y, u) })
  return { lengthMm, dropMm: Math.abs(edge.elevationMm - edge.neighborElevationMm),
    seed: `${a.x}/${a.y}/${b.x}/${b.y}`, tangent, normal, station, lip }
}

export type WaterfallFrame = ReturnType<typeof waterfallFrame>

/** Cosmetic faces leave the existing landing and walk route clear. */
export function naturalEdgeOpeningClearance(edge: ProjectedTerrainEdge, connections: readonly ProjectedConnection[]) {
  const openings = connections.filter(row => row.surfaceIds?.includes(edge.sourceAreaId)
    || (edge.neighborAreaId && row.surfaceIds?.includes(edge.neighborAreaId))).flatMap(row => {
    const line = row.route?.centerlineMm ?? [row.start, row.end]
    return line.slice(1).map((b, i) => ({ a: line[i], b, radius: row.widthMm / 2 }))
  })
  return (p: PointMm) => {
    let clearance = Infinity
    for (const { a, b, radius } of openings) clearance = Math.min(clearance, distanceToSegment(p, a, b) - radius)
    return Math.max(0, clearance)
  }
}

/** Sample the original 3D rows once at full-lip mesh stations. The map face,
 * receiving foam and clipped mesh spans interpolate those same cross sections. */
export function detailWaterfallSection(edge: ProjectedTerrainEdge, connections: readonly ProjectedConnection[] = []) {
  if (!isWaterfallLip(edge)) return
  const frame = waterfallFrame(edge), clearance = naturalEdgeOpeningClearance(edge, connections)
  const segments = Math.max(1, Math.min(108, Math.ceil(frame.lengthMm / 112)))
  const stations = Array.from({ length: segments + 1 }, (_, i) => i / segments)
  const columns = stations.map(u => {
    const p = frame.lip(u), profile = naturalEdgeSection(edge.naturalFinish!, p, frame.dropMm, true)
    const reach = Math.min(profile.reach * .46, 550, clearance(p) * .75)
    return profile.rows.map(row => ({ fall: row.fall, reach: reach * row.reach / Math.max(1, profile.reach) }))
  })
  const between = (u: number) => {
    const t = Math.max(0, Math.min(1, u)) * segments, i = Math.min(segments - 1, Math.floor(t))
    return { left: columns[i], right: columns[i + 1], t: t - i }
  }
  const offset = (u: number, reach: number) => {
    const p = frame.lip(u)
    return { x: p.x + frame.normal.x * reach, y: p.y + frame.normal.y * reach }
  }
  const reachAt = (u: number) => {
    const { left, right, t } = between(u)
    return mix(left.at(-1)!.reach, right.at(-1)!.reach, t)
  }
  const point = (u: number, fall: number) => {
    const { left, right, t } = between(u)
    const height = (i: number) => mix(left[i].fall, right[i].fall, t)
    let j = 1
    while (j < left.length - 1 && height(j) < fall) j++
    const upper = height(j - 1), depth = (fall - upper) / (height(j) - upper)
    return offset(u, mix(mix(left[j - 1].reach, right[j - 1].reach, t), mix(left[j].reach, right[j].reach, t), depth))
  }
  const rowsAt = (u: number) => {
    const { left, right, t } = between(u)
    return left.map((row, i) => ({ fall: mix(row.fall, right[i].fall, t), point: offset(u, mix(row.reach, right[i].reach, t)) }))
  }
  // Parameterize cuts relative to the exposed span while keeping every
  // original mesh station inside it. The end cuts are its actual openings.
  const spanCuts = (a: PointMm, b: PointMm) => {
    const from = frame.station(a), to = frame.station(b)
    const cuts = stations.map(u => (u - from) / (to - from)).filter(t => t > 1e-10 && t < 1 - 1e-10)
    if (from > to) cuts.reverse()
    return [0, ...cuts, 1]
  }
  return { ...frame, reachAt, point, toe: (u: number) => offset(u, reachAt(u)), rowsAt, spanCuts,
    hasReach: columns.some(rows => rows.at(-1)!.reach > 0) }
}

export type DetailWaterfallSection = NonNullable<ReturnType<typeof detailWaterfallSection>>
