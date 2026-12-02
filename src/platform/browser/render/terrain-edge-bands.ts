import { reliefSegmentCuts, sampleTerrainRelief, type TerrainRelief } from '../../../shared/geometry/terrain-relief.js'
import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import type { ProjectedSurface, ProjectedTerrainEdge, Projection } from '../../../shared/projection/types.js'
import { shadowDirection } from '../../../shared/visual/directional-light.js'

interface DirectedEdge {
  edge: ProjectedTerrainEdge
  a: PointMm
  b: PointMm
  direction: PointMm
  length: number
  order: number
}

export interface TerrainEdgeRun {
  highAreaId: string | null
  edges: DirectedEdge[]
  points: PointMm[]
  closed: boolean
}

export interface TerrainBandCell {
  edge: ProjectedTerrainEdge
  top: [PointMm, PointMm]
  foot: [PointMm, PointMm]
  bevels: { anchor: PointMm; a: PointMm; b: PointMm }[]
}

const positionKey = ({ x, y }: PointMm) => `${x},${y}`
const cross = (u: PointMm, v: PointMm) => u.x * v.y - u.y * v.x
const subtract = (a: PointMm, b: PointMm) => ({ x: a.x - b.x, y: a.y - b.y })
const offset = (p: PointMm, direction: PointMm, mm: number) => ({ x: p.x + direction.x * mm, y: p.y + direction.y * mm })
export const mixPoints = (a: PointMm, b: PointMm, t: number) => offset(a, subtract(b, a), t)

export const CANYON_CONTACT_RISE_MM = 50

export function isCanyonRockContact(edge: ProjectedTerrainEdge, source?: ProjectedSurface, neighbor?: ProjectedSurface) {
  return edge.naturalFinish?.form === 'layered' && !!edge.naturalFinish.weathering && !edge.customFinish && !edge.shoreline
    && source?.reliefFinish === 'canyon-strata-v1' && neighbor?.reliefFinish === 'canyon-strata-v1'
    && !!source.relief && !!neighbor.relief && !source.waterSurface && !neighbor.waterSurface
}

/** The height difference is affine between the cuts of both saved reliefs. Only
 * expose a wall where there is a sustained drop on one side of the contact. */
export function exposedCanyonWalls(edge: ProjectedTerrainEdge, source: { grid: TerrainRelief; bounds: BoundsMm },
  neighbor: { grid: TerrainRelief; bounds: BoundsMm }): ProjectedTerrainEdge[] {
  const { start, end } = edge
  const cuts = [...new Set([...reliefSegmentCuts(source.grid, source.bounds, start, end),
    ...reliefSegmentCuts(neighbor.grid, neighbor.bounds, start, end)])].sort((a, b) => a - b)
  const elevations = (t: number) => {
    const site = mixPoints(start, end, t)
    return [edge.elevationMm + sampleTerrainRelief(source.grid, source.bounds, site).offsetMm,
      edge.neighborElevationMm + sampleTerrainRelief(neighbor.grid, neighbor.bounds, site).offsetMm] as const
  }
  const differences = cuts.map(t => { const [high, low] = elevations(t); return high - low })
  const plan: { start: number; end: number; peak: number; peakRise: number }[] = []
  for (const sign of [1, -1]) {
    const runs: typeof plan = []
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1], b = cuts[i], left = differences[i - 1] * sign, right = differences[i] * sign
      if (Math.max(left, right) <= CANYON_CONTACT_RISE_MM) continue
      const cross = () => a + (b - a) * (CANYON_CONTACT_RISE_MM - left) / (right - left)
      const from = left >= CANYON_CONTACT_RISE_MM ? a : cross(), to = right >= CANYON_CONTACT_RISE_MM ? b : cross()
      if (to - from <= 1e-10) continue
      const peakRise = Math.max(left, right), peak = left > right ? a : b, run = runs.at(-1)
      if (run && left > CANYON_CONTACT_RISE_MM && Math.abs(run.end - from) < 1e-10) {
        run.end = to
        if (peakRise > run.peakRise) { run.peak = peak; run.peakRise = peakRise }
      } else runs.push({ start: from, end: to, peak, peakRise })
    }
    plan.push(...runs)
  }
  const walls = plan.sort((a, b) => a.start - b.start)
  const rise = (t: number) => { const [a, b] = elevations(t); return Math.abs(a - b) }
  return walls.flatMap(({ start: from, end: to, peak, peakRise }) => {
    // A local outcrop can open and close within the same saved segment.
    const nodes = peakRise > Math.max(rise(from), rise(to)) + 1 ? [from, peak, to] : [from, to]
    return nodes.slice(1).map((b, i) => {
      const a = nodes[i], [elevationMm, neighborElevationMm] = elevations((a + b) / 2)
      return { ...edge, kind: 'cliff' as const, start: mixPoints(start, end, a), end: mixPoints(start, end, b), elevationMm, neighborElevationMm }
    })
  })
}

/** Trace only unambiguous vertices on the same exposed carrier. For cliffs the
 * high side stays on the left, even when the canonical source is the low area. */
export function terrainEdgeRuns(edges: readonly ProjectedTerrainEdge[]): TerrainEdgeRun[] {
  const groups = new Map<string, { highAreaId: string | null; edges: DirectedEdge[] }>()
  for (const [order, edge] of edges.entries()) {
    const reverse = edge.kind === 'cliff' && edge.neighborElevationMm > edge.elevationMm
    const highAreaId = edge.kind === 'cliff' ? reverse ? edge.neighborAreaId : edge.sourceAreaId : null
    const key = JSON.stringify([edge.kind, highAreaId ?? edge.sourceAreaId,
      edge.naturalFinish ? 'natural' : Math.max(edge.elevationMm, edge.neighborElevationMm)])
    const a = reverse ? edge.end : edge.start, b = reverse ? edge.start : edge.end
    const { x, y } = subtract(b, a), length = Math.hypot(x, y)
    if (!length) continue
    const directed = { edge, a, b, direction: { x: x / length, y: y / length }, length, order }
    const group = groups.get(key)
    if (group) group.edges.push(directed)
    else groups.set(key, { highAreaId, edges: [directed] })
  }
  const result: { run: TerrainEdgeRun; order: number }[] = []
  for (const group of groups.values()) {
    const starts = new Map<string, DirectedEdge | null>(), ends = new Map<string, DirectedEdge | null>()
    for (const edge of group.edges) {
      const a = positionKey(edge.a), b = positionKey(edge.b)
      starts.set(a, starts.has(a) ? null : edge)
      ends.set(b, ends.has(b) ? null : edge)
    }
    const hasPrevious = (edge: DirectedEdge) => !!ends.get(positionKey(edge.a)) && starts.get(positionKey(edge.a)) === edge
    const visited = new Set<DirectedEdge>()
    for (const first of [...group.edges.filter(edge => !hasPrevious(edge)), ...group.edges]) {
      if (visited.has(first)) continue
      const chain = [], points = [first.a]
      let edge: DirectedEdge | null | undefined = first, order = first.order
      while (edge && !visited.has(edge)) {
        visited.add(edge); chain.push(edge); points.push(edge.b)
        order = Math.min(order, edge.order)
        const end = positionKey(edge.b)
        edge = ends.get(end) === edge ? starts.get(end) : null
      }
      const closed = edge === first
      if (closed) points.pop()
      result.push({ run: { highAreaId: group.highAreaId, edges: chain, points, closed }, order })
    }
  }
  return result.sort((a, b) => a.order - b.order).map(({ run }) => run)
}

export function cliffBandWidth(edge: ProjectedTerrainEdge, theme: Projection['theme']): number {
  if (edge.kind !== 'cliff') return 0
  const delta = Math.abs(edge.elevationMm - edge.neighborElevationMm), cliff = theme?.terrainCliff
  if (!delta) return 0
  return edge.customFinish ? edge.style.bandWidthMm : Math.min(edge.style.bandWidthMm, cliff?.maxOffsetMm ?? 600, Math.round((cliff?.offsetFactor ?? .18) * delta))
}

/** Face thickness follows the real lower side, including canonical sources that are the lower area. */
export function terrainFace(edge: ProjectedTerrainEdge, projection: Pick<Projection, 'theme'>): PointMm[] {
  const delta = Math.abs(edge.elevationMm - edge.neighborElevationMm)
  if (!delta || edge.kind !== 'cliff') return []
  const a = edge.start, b = edge.end, length = Math.hypot(b.x - a.x, b.y - a.y), sign = edge.elevationMm > edge.neighborElevationMm ? 1 : -1
  const width = cliffBandWidth(edge, projection.theme)
  const dx = (b.y - a.y) / length * sign * width, dy = -(b.x - a.x) / length * sign * width
  return width ? [a, b, { x: b.x + dx, y: b.y + dy }, { x: a.x + dx, y: a.y + dy }] : []
}

/** A swept edge silhouette, displaced once toward world SE; face-normal offset is not added. */
export function terrainShadow(edge: ProjectedTerrainEdge, projection: Pick<Projection, 'theme' | 'visual'>): PointMm[] {
  const cliff = projection.theme?.terrainCliff
  if (edge.kind !== 'cliff' || !cliff?.opacity) return []
  const delta = Math.abs(edge.elevationMm - edge.neighborElevationMm), offset = Math.round(Math.min(cliff.maxOffsetMm, cliff.offsetFactor * delta))
  const direction = shadowDirection(projection.visual?.environment.lightDirectionDeg ?? cliff.directionDeg)
  const dx = direction.x * offset, dy = direction.y * offset
  return offset ? [edge.start, edge.end, { x: edge.end.x + dx, y: edge.end.y + dy }, { x: edge.start.x + dx, y: edge.start.y + dy }] : []
}

/** A bounded miter shares identical feet on both segments. A sharp exterior
 * turn gets a bevel. At a short inside turn the quads overlap, so the band
 * keeps its coverage without folding either cell back across its own top. */
export function terrainBandCells(run: TerrainEdgeRun, widthAt: (edge: ProjectedTerrainEdge, point: PointMm) => number, side: 1 | -1,
  roundedRock = false): TerrainBandCell[] {
  const rounded = (edge: ProjectedTerrainEdge) => edge.naturalFinish?.form === 'layered' || edge.wetFoot && edge.naturalFinish?.form === 'stone'
  const widths = run.edges.map(({ edge, a, b }) => [widthAt(edge, a), widthAt(edge, b)] as const)
  const cells = run.edges.map(({ edge, a, b, direction }, index): TerrainBandCell => {
    const normal = { x: direction.y, y: -direction.x }, [first, last] = widths[index]
    return { edge, top: [a, b], foot: [offset(a, normal, first * side), offset(b, normal, last * side)], bevels: [] }
  })
  for (let i = run.closed ? 0 : 1; i < cells.length; i++) {
    const j = (i + cells.length - 1) % cells.length
    const before = run.edges[j], after = run.edges[i], u = before.direction, v = after.direction
    const left = cells[j], right = cells[i], a = left.foot[1], b = right.foot[0], vertex = after.a
    const [beforeWidth, afterWidth] = [widths[j][1], widths[i][0]]
    const turn = cross(u, v), width = Math.max(beforeWidth, afterWidth)
    if (roundedRock && rounded(before.edge) && rounded(after.edge)) {
      // Broad toes can exceed the length of a short side at a joint. The two
      // beds share a bounded bisector; an inner turn cannot pull the foot
      // backwards past either neighbouring cross-section.
      const nx = u.y + v.y, ny = -u.x - v.x, norm = Math.hypot(nx, ny)
      const inward = turn * side < 0 ? Math.abs(turn) / (norm || 1) : 0
      const reach = Math.min((beforeWidth + afterWidth) / 2,
        inward > .001 ? .45 * Math.min(before.length, after.length) / inward : Infinity)
      left.foot[1] = right.foot[0] = norm > .01 ? offset(vertex, { x: nx / norm, y: ny / norm }, reach * side) : vertex
      continue
    }
    if (!beforeWidth || !afterWidth) continue
    if (Math.abs(turn) < 1e-8) {
      if (before.edge.naturalFinish && after.edge.naturalFinish && u.x * v.x + u.y * v.y > 0) {
        left.foot[1] = right.foot[0] = mixPoints(a, b, .5)
      }
      continue
    }
    const gap = subtract(b, a), advance = cross(gap, v) / turn, retreat = cross(gap, u) / turn
    const miter = offset(a, u, advance)
    if (Math.hypot(miter.x - vertex.x, miter.y - vertex.y) <= 1.6 * width
      && advance >= -before.length * .45 && retreat <= after.length * .45) {
      left.foot[1] = right.foot[0] = miter
    } else if (turn * side > 0) {
      const mid = mixPoints(a, b, .5)
      left.bevels.push({ anchor: vertex, a, b: mid })
      right.bevels.push({ anchor: vertex, a: mid, b })
    }
  }
  return cells.filter((_, i) => widths[i][0] > 0 || widths[i][1] > 0)
}
