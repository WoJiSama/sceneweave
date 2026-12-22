import {
  distancePointToSegmentMm, isLayerHidden, matchesConstructionSite, measureFluidCenterlineMm, pointInPolygonMm, polygonAreaMm2,
  projectFluidCenterlineSegmentMm,
  type Id, type PointMm, type RoomV2, type TerrainHeightfieldV2, type WorldViewV2,
} from '@sceneweave/core'
import { fluidRing, segmentBounds, spatialIndex, type FluidRing } from './fluid-geometry.js'
import { decodeHeightfieldRle, encodeHeightfieldRle, sampleHeightfieldMm, smoothstep } from './heightfield.js'
import { terrainElevation, terrainGrid } from './sculpt.js'

export interface ReactiveGradingOptions {
  /** Max spacing (mm) between two rooms to share one level plinth via Union-Find. Default 1200. */
  clusterGapMm?: number
  /** Pad apron transition width (mm). Default 2200. */
  padApronMm?: number
  /** Max allowed longitudinal road grade during relaxation. Default 0.72. */
  maxRoadGrade?: number
  /** Relaxation passes along road ribbon. Default 20. */
  relaxPasses?: number
  /** Minimum exposed drop (mm) below room floor to emit a foundation segment. Default 40. */
  minFoundationDropMm?: number
  /** Maximum segment subdivision length (mm) for stepped foundations. Default 600. */
  foundationStepMm?: number
}

export interface RoomPlinthClusterMm {
  roomIds: Id[]
  elevationMm: number
}

export interface ReactiveFoundationSegmentMm {
  startMm: PointMm
  endMm: PointMm
  topElevationMm: number
  bottomElevationMm: number
}

export interface ReactiveFoundationPlanMm {
  roomId: Id
  segments: ReactiveFoundationSegmentMm[]
  maxDropMm: number
}

export interface ReactiveGradingResult {
  heightfield: TerrainHeightfieldV2
  clusters: RoomPlinthClusterMm[]
  roomElevationsMm: Record<Id, number>
  foundations: ReactiveFoundationPlanMm[]
}

const DEFAULT_CLUSTER_GAP_MM = 1200
const DEFAULT_PAD_APRON_MM = 2200
const DEFAULT_MAX_ROAD_GRADE = 0.72
const DEFAULT_RELAX_PASSES = 20
const DEFAULT_MIN_FOUNDATION_DROP_MM = 40
const DEFAULT_FOUNDATION_STEP_MM = 600
const GATE_SEARCH_RANGE_MM = 12000

interface PolyEntry {
  room: RoomV2
  ring: FluidRing
  areaMm2: number
  naturalRelMm: number
  targetRelMm: number
}

interface GateThresholdAnchor {
  centerMm: PointMm
  tx: number
  ty: number
  nx: number
  ny: number
  halfWidthMm: number
  halfThicknessMm: number
  targetRelMm: number
  clusterA: Id
  clusterB: Id
}

function pointInGateAnchor(anchor: GateThresholdAnchor, p: PointMm): boolean {
  const dx = p.x - anchor.centerMm.x
  const dy = p.y - anchor.centerMm.y
  const along = Math.abs(dx * anchor.tx + dy * anchor.ty)
  const across = Math.abs(dx * anchor.nx + dy * anchor.ny)
  return along <= anchor.halfWidthMm && across <= anchor.halfThicknessMm
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function segmentsIntersect(a: PointMm, b: PointMm, c: PointMm, d: PointMm): boolean {
  const orient = (p: PointMm, q: PointMm, r: PointMm) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const o1 = orient(a, b, c)
  const o2 = orient(a, b, d)
  const o3 = orient(c, d, a)
  const o4 = orient(c, d, b)
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)
}

function polygonDistanceMm(a: PointMm[], b: PointMm[]): number {
  let minDist = Infinity
  for (let i = 0; i < a.length; i++) {
    const p1 = a[i]
    const p2 = a[(i + 1) % a.length]
    for (let j = 0; j < b.length; j++) {
      const q1 = b[j]
      const q2 = b[(j + 1) % b.length]
      if (segmentsIntersect(p1, p2, q1, q2)) return 0
      const d = Math.min(
        distancePointToSegmentMm(p1, q1, q2).distMm,
        distancePointToSegmentMm(p2, q1, q2).distMm,
        distancePointToSegmentMm(q1, p1, p2).distMm,
        distancePointToSegmentMm(q2, p1, p2).distMm,
      )
      if (d < minDist) minDist = d
      if (minDist === 0) return 0
    }
  }
  if (minDist > 0 && (pointInPolygonMm(a[0], b) || pointInPolygonMm(b[0], a))) return 0
  return minDist
}

function boundsOverlapPadded(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  pad: number,
): boolean {
  return (
    a.x - pad <= b.x + b.width &&
    b.x - pad <= a.x + a.width &&
    a.y - pad <= b.y + b.height &&
    b.y - pad <= a.y + a.height
  )
}

function nearestDistanceToRingMm(ring: FluidRing, point: PointMm, maxDistMm = Infinity): number {
  if (ring.contains(point, true)) return 0
  const hit = ring.index.nearest(point, edge => projectFluidCenterlineSegmentMm(edge, point), maxDistMm + 1)
  return hit ? hit.separationMm : Infinity
}

function nearestPointOnRingMm(ring: FluidRing, point: PointMm, maxDistMm = Infinity): { pointMm: PointMm; distMm: number } | undefined {
  let bestDist = maxDistMm
  let bestPt: PointMm | undefined
  for (const edge of ring.edges) {
    const hit = distancePointToSegmentMm(point, edge.startMm, edge.endMm)
    if (hit.distMm < bestDist) {
      bestDist = hit.distMm
      bestPt = hit.projectedMm
    }
  }
  return bestPt ? { pointMm: bestPt, distMm: bestDist } : undefined
}

function sampleRoomGroundRelMm(
  grid: TerrainHeightfieldV2,
  samples: Int32Array,
  polygon: PointMm[],
): number {
  let sum = 0
  let count = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    cx += a.x
    cy += a.y
    sum += sampleHeightfieldMm(grid, a.x, a.y, samples)
    sum += sampleHeightfieldMm(grid, (a.x + b.x) / 2, (a.y + b.y) / 2, samples)
    count += 2
  }
  if (polygon.length > 0) {
    sum += sampleHeightfieldMm(grid, cx / polygon.length, cy / polygon.length, samples)
    count += 1
  }
  return count > 0 ? sum / count : 0
}

function sampleBilinearFloat(
  grid: TerrainHeightfieldV2,
  field: Float64Array,
  xMm: number,
  yMm: number,
): number {
  const { cols, rows, originMm, cellSizeMm } = grid
  const gx = clamp((xMm - originMm.x) / cellSizeMm, 0, cols - 1)
  const gy = clamp((yMm - originMm.y) / cellSizeMm, 0, rows - 1)
  const x0 = Math.min(Math.floor(gx), Math.max(0, cols - 2))
  const y0 = Math.min(Math.floor(gy), Math.max(0, rows - 2))
  const x1 = Math.min(x0 + 1, cols - 1)
  const y1 = Math.min(y0 + 1, rows - 1)
  const tx = gx - x0
  const ty = gy - y0
  const a = field[y0 * cols + x0]
  const b = field[y0 * cols + x1]
  const c = field[y1 * cols + x0]
  const d = field[y1 * cols + x1]
  const top = a + (b - a) * tx
  const bottom = c + (d - c) * tx
  return top + (bottom - top) * ty
}

/**
 * Computes stepped masonry foundation plans for exposed room edges on sloped terrain.
 * Walks each room polygon edge in segments of <= foundationStepMm, samples ground height at
 * start/mid/end, and emits segments wherever roomTopElevation - minGroundElevation >= minFoundationDropMm.
 */
export function computeSlopedFoundationsMm(
  view: WorldViewV2,
  roomElevationsMm?: Record<Id, number>,
  options?: Pick<ReactiveGradingOptions, 'minFoundationDropMm' | 'foundationStepMm'>,
): ReactiveFoundationPlanMm[] {
  if (view.floor.terrainDomain === 'none') return []
  const minFoundationDropMm = Math.max(0, options?.minFoundationDropMm ?? DEFAULT_MIN_FOUNDATION_DROP_MM)
  const foundationStepMm = Math.max(50, options?.foundationStepMm ?? DEFAULT_FOUNDATION_STEP_MM)

  const hf = view.floor.heightfield
  const decoded = hf ? decodeHeightfieldRle(hf) : undefined
  const floorDatum = view.floor.elevationMm

  const sampleGroundWorldMm = (p: PointMm): number =>
    floorDatum + (hf && decoded ? sampleHeightfieldMm(hf, p.x, p.y, decoded) : 0)

  const rooms = view.rooms.filter(r => matchesConstructionSite(r, null, view.excavations))
    .filter(r => r.floorId === view.floor.id && r.visibility === 'public' && !isLayerHidden(view.layers, r.layerId) && r.polygonMm.length >= 3)
    .toSorted((a, b) => a.id.localeCompare(b.id))

  const plans: ReactiveFoundationPlanMm[] = []
  for (const room of rooms) {
    const topElevationMm = Math.round(roomElevationsMm?.[room.id] ?? room.elevationMm)
    const segments: ReactiveFoundationSegmentMm[] = []
    let maxDropMm = 0
    const poly = room.polygonMm

    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % poly.length]
      const edgeLen = Math.hypot(b.x - a.x, b.y - a.y)
      if (edgeLen < 1) continue
      const subCount = Math.max(1, Math.ceil(edgeLen / foundationStepMm))
      for (let s = 0; s < subCount; s++) {
        const t0 = s / subCount
        const t1 = (s + 1) / subCount
        const startMm: PointMm = {
          x: Math.round(a.x + (b.x - a.x) * t0),
          y: Math.round(a.y + (b.y - a.y) * t0),
        }
        const endMm: PointMm = {
          x: Math.round(a.x + (b.x - a.x) * t1),
          y: Math.round(a.y + (b.y - a.y) * t1),
        }
        const midMm: PointMm = {
          x: (startMm.x + endMm.x) / 2,
          y: (startMm.y + endMm.y) / 2,
        }
        const minGround = Math.min(
          sampleGroundWorldMm(startMm),
          sampleGroundWorldMm(midMm),
          sampleGroundWorldMm(endMm),
        )
        const bottomElevationMm = Math.round(minGround)
        const dropMm = topElevationMm - bottomElevationMm
        if (dropMm >= minFoundationDropMm) {
          segments.push({ startMm, endMm, topElevationMm, bottomElevationMm })
          if (dropMm > maxDropMm) maxDropMm = dropMm
        }
      }
    }

    if (segments.length > 0) {
      plans.push({ roomId: room.id, segments, maxDropMm })
    }
  }

  return plans
}

/**
 * Multi-entity reactive terrain grading solver:
 * 1. Clusters adjacent/touching public rooms via Union-Find to share one area-weighted plinth datum
 *    (biased toward approaching downhill road endpoints).
 * 2. Reconciles elevation cliffs between room clusters separated by walls with archway/door openings.
 * 3. Locks water areas at their datum, blends building pads with smooth apron falloff, and relaxes
 *    longitudinal road ribbons within maxRoadGrade while keeping water, rooms, and gate thresholds fixed.
 * 4. Computes stepped masonry foundation plans for exposed room edges.
 */
export function gradeWorldTerrainReactiveMm(
  view: WorldViewV2,
  options?: ReactiveGradingOptions,
): ReactiveGradingResult {
  if (view.floor.terrainDomain === 'none') throw new Error('本层没有独立高度场，请到地形所在楼层整地。')
  const clusterGapMm = Math.max(0, options?.clusterGapMm ?? DEFAULT_CLUSTER_GAP_MM)
  const padApronMm = Math.max(0, options?.padApronMm ?? DEFAULT_PAD_APRON_MM)
  const maxRoadGrade = Math.max(0.05, options?.maxRoadGrade ?? DEFAULT_MAX_ROAD_GRADE)
  const relaxPasses = Math.max(0, Math.round(options?.relaxPasses ?? DEFAULT_RELAX_PASSES))

  const baseBounds = view.floor.boundsMm.width > 0 && view.floor.boundsMm.height > 0
    ? view.floor.boundsMm
    : view.boundsMm
  const grid = terrainGrid({ boundsMm: baseBounds, heightfield: view.floor.heightfield })
  const source = decodeHeightfieldRle(grid)
  const floorDatum = view.floor.elevationMm

  // Project only the surface. Even a public tunnel sharing the same editing
  // floor must not leave a road grade, gate threshold or plinth on the ridge.
  const surface = (item: { spaceId?: Id }) => matchesConstructionSite(item, null, view.excavations)
  const rooms = view.rooms.filter(surface)
    .filter(r => r.floorId === view.floor.id && r.visibility === 'public' && !isLayerHidden(view.layers, r.layerId) && r.polygonMm.length >= 3)
    .toSorted((a, b) => a.id.localeCompare(b.id))

  const roads = view.paths.filter(surface)
    .filter(p => p.floorId === view.floor.id && p.kind === 'road' && p.visibility === 'public' && !isLayerHidden(view.layers, p.layerId) && p.centerlineMm.length >= 2)
    .toSorted((a, b) => a.id.localeCompare(b.id))

  const waters = view.terrainAreas.filter(
    a => a.floorId === view.floor.id && a.kind === 'water' && a.visibility === 'public' && surface(a)
      && !isLayerHidden(view.layers, a.layerId) && a.polygonMm.length >= 3,
  )

  const walls = view.walls.filter(surface)
    .filter(w => w.floorId === view.floor.id && !isLayerHidden(view.layers, w.layerId))
    .toSorted((a, b) => a.id.localeCompare(b.id))

  // Prepare room entries with road-endpoint downhill bias
  const roadEndpoints: Array<{ pointMm: PointMm; groundRelMm: number; approachMm: number }> = []
  for (const road of roads) {
    const start = road.centerlineMm[0]
    const end = road.centerlineMm[road.centerlineMm.length - 1]
    const approachMm = Math.max(clusterGapMm, road.widthMm + 1500)
    roadEndpoints.push({
      pointMm: start,
      groundRelMm: sampleHeightfieldMm(grid, start.x, start.y, source),
      approachMm,
    })
    roadEndpoints.push({
      pointMm: end,
      groundRelMm: sampleHeightfieldMm(grid, end.x, end.y, source),
      approachMm,
    })
  }

  const entries: PolyEntry[] = rooms.map(room => {
    const ring = fluidRing(room.polygonMm)
    const areaMm2 = Math.max(1, Math.abs(polygonAreaMm2(room.polygonMm)))
    const naturalRelMm = sampleRoomGroundRelMm(grid, source, room.polygonMm)
    let targetRelMm = naturalRelMm

    // Bias toward nearest approaching road endpoint (stronger if downhill so doors meet street)
    let nearestDist = Infinity
    let nearestEndRel: number | undefined
    for (const ep of roadEndpoints) {
      const dist = nearestDistanceToRingMm(ring, ep.pointMm, ep.approachMm)
      if (dist <= ep.approachMm && dist < nearestDist) {
        nearestDist = dist
        nearestEndRel = ep.groundRelMm
      }
    }
    if (nearestEndRel !== undefined) {
      const bias = nearestEndRel < naturalRelMm ? 0.35 : 0.15
      targetRelMm = naturalRelMm + (nearestEndRel - naturalRelMm) * bias
    }

    return { room, ring, areaMm2, naturalRelMm, targetRelMm }
  })

  // 1. Union-Find plinth clustering for nearby/touching public rooms
  const parent = entries.map((_, i) => i)
  const find = (x: number): number => {
    let root = x
    while (parent[root] !== root) root = parent[root]
    while (parent[x] !== root) {
      const next = parent[x]
      parent[x] = root
      x = next
    }
    return root
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    // Always attach larger-id root under smaller-id root for deterministic cluster ids
    if (entries[ra].room.id <= entries[rb].room.id) parent[rb] = ra
    else parent[ra] = rb
  }

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (find(i) === find(j)) continue
      if (!boundsOverlapPadded(entries[i].ring.bounds, entries[j].ring.bounds, clusterGapMm)) continue
      if (polygonDistanceMm(entries[i].room.polygonMm, entries[j].room.polygonMm) <= clusterGapMm) {
        union(i, j)
      }
    }
  }

  const clusterGroups = new Map<Id, PolyEntry[]>()
  for (let i = 0; i < entries.length; i++) {
    const rootId = entries[find(i)].room.id
    const group = clusterGroups.get(rootId)
    if (group) group.push(entries[i])
    else clusterGroups.set(rootId, [entries[i]])
  }

  interface ClusterState {
    id: Id
    entries: PolyEntry[]
    roomIds: Id[]
    totalArea: number
    relElevationMm: number
  }

  const clusterMap = new Map<Id, ClusterState>()
  const sortedClusterIds = [...clusterGroups.keys()].toSorted((a, b) => a.localeCompare(b))
  for (const cid of sortedClusterIds) {
    const group = clusterGroups.get(cid)!
    let areaSum = 0
    let weightedSum = 0
    for (const e of group) {
      areaSum += e.areaMm2
      weightedSum += e.areaMm2 * e.targetRelMm
    }
    clusterMap.set(cid, {
      id: cid,
      entries: group,
      roomIds: group.map(e => e.room.id),
      totalArea: Math.max(1, areaSum),
      relElevationMm: terrainElevation(weightedSum / Math.max(1, areaSum)),
    })
  }

  // 2. Gate / archway facing-pad reconciliation across wall openings separating different clusters
  interface GateLink {
    centerMm: PointMm
    tx: number
    ty: number
    nx: number
    ny: number
    halfWidthMm: number
    halfThicknessMm: number
    clusterPos: ClusterState
    clusterNeg: ClusterState
    distPos: number
    distNeg: number
  }

  const gateLinks: GateLink[] = []
  const clustersList = sortedClusterIds.map(id => clusterMap.get(id)!)

  if (clustersList.length >= 2) {
    for (const wall of walls) {
      const dx = wall.endMm.x - wall.startMm.x
      const dy = wall.endMm.y - wall.startMm.y
      const wallLen = Math.hypot(dx, dy)
      if (wallLen < 1) continue
      const tx = dx / wallLen
      const ty = dy / wallLen
      const nx = -ty
      const ny = tx

      for (const op of wall.openings) {
        if (op.kind !== 'door') continue
        if (op.secret && !op.revealed) continue

        const centerMm: PointMm = {
          x: wall.startMm.x + tx * op.centerOffsetMm,
          y: wall.startMm.y + ty * op.centerOffsetMm,
        }

        let bestPos: { cluster: ClusterState; dist: number } | undefined
        let bestNeg: { cluster: ClusterState; dist: number } | undefined

        for (const cluster of clustersList) {
          let closestDist = GATE_SEARCH_RANGE_MM
          let closestPt: PointMm | undefined
          for (const e of cluster.entries) {
            const hit = nearestPointOnRingMm(e.ring, centerMm, closestDist)
            if (hit) {
              closestDist = hit.distMm
              closestPt = hit.pointMm
            }
          }
          if (!closestPt) continue
          const vx = closestPt.x - centerMm.x
          const vy = closestPt.y - centerMm.y
          const side = vx * nx + vy * ny
          if (Math.abs(side) < 1) continue
          if (side > 0) {
            if (!bestPos || closestDist < bestPos.dist) bestPos = { cluster, dist: closestDist }
          } else {
            if (!bestNeg || closestDist < bestNeg.dist) bestNeg = { cluster, dist: closestDist }
          }
        }

        if (bestPos && bestNeg && bestPos.cluster.id !== bestNeg.cluster.id) {
          gateLinks.push({
            centerMm,
            tx,
            ty,
            nx,
            ny,
            halfWidthMm: Math.max(op.widthMm / 2, grid.cellSizeMm * 0.5),
            halfThicknessMm: Math.max(wall.thicknessMm / 2, 150),
            clusterPos: bestPos.cluster,
            clusterNeg: bestNeg.cluster,
            distPos: bestPos.dist,
            distNeg: bestNeg.dist,
          })
        }
      }
    }

    // Iteratively reconcile any facing-pad cliffs exceeding maxRoadGrade
    for (let pass = 0; pass < 6; pass++) {
      let changed = false
      for (const link of gateLinks) {
        const runMm = Math.max(1, link.distPos + link.distNeg)
        const maxDiffMm = runMm * maxRoadGrade
        const diff = link.clusterPos.relElevationMm - link.clusterNeg.relElevationMm
        if (Math.abs(diff) <= maxDiffMm + 1e-6) continue
        const excess = Math.abs(diff) - maxDiffMm
        const sign = diff > 0 ? 1 : -1
        const invPos = 1 / link.clusterPos.totalArea
        const invNeg = 1 / link.clusterNeg.totalArea
        const invSum = invPos + invNeg
        link.clusterPos.relElevationMm = terrainElevation(link.clusterPos.relElevationMm - sign * excess * (invPos / invSum))
        link.clusterNeg.relElevationMm = terrainElevation(link.clusterNeg.relElevationMm + sign * excess * (invNeg / invSum))
        changed = true
      }
      if (!changed) break
    }
  }

  const gateAnchors: GateThresholdAnchor[] = gateLinks.map(link => {
    const runMm = Math.max(1, link.distPos + link.distNeg)
    const t = link.distNeg / runMm
    return {
      centerMm: link.centerMm,
      tx: link.tx,
      ty: link.ty,
      nx: link.nx,
      ny: link.ny,
      halfWidthMm: link.halfWidthMm,
      halfThicknessMm: link.halfThicknessMm,
      targetRelMm: link.clusterNeg.relElevationMm + (link.clusterPos.relElevationMm - link.clusterNeg.relElevationMm) * t,
      clusterA: link.clusterPos.id,
      clusterB: link.clusterNeg.id,
    }
  })

  // 3. Water lock, pad blending, gate anchors, and iterative road relaxation
  const { cols, rows, originMm, cellSizeMm } = grid
  const count = cols * rows
  const height = new Float64Array(count)
  for (let i = 0; i < count; i++) height[i] = source[i]

  const lockedWater = new Uint8Array(count)
  const lockedRoom = new Uint8Array(count)
  const lockedGate = new Uint8Array(count)

  // Water areas remain strictly locked at their authored heightfield elevation
  const waterRings = waters.map(w => fluidRing(w.polygonMm))
  for (const ring of waterRings) {
    const c0 = clamp(Math.floor((ring.bounds.x - originMm.x) / cellSizeMm), 0, cols - 1)
    const c1 = clamp(Math.ceil((ring.bounds.x + ring.bounds.width - originMm.x) / cellSizeMm), 0, cols - 1)
    const r0 = clamp(Math.floor((ring.bounds.y - originMm.y) / cellSizeMm), 0, rows - 1)
    const r1 = clamp(Math.ceil((ring.bounds.y + ring.bounds.height - originMm.y) / cellSizeMm), 0, rows - 1)
    for (let row = r0; row <= r1; row++) {
      const y = originMm.y + row * cellSizeMm
      for (let col = c0; col <= c1; col++) {
        const x = originMm.x + col * cellSizeMm
        if (ring.contains({ x, y }, true)) lockedWater[row * cols + col] = 1
      }
    }
  }

  // Blend room plinth pads and smooth aprons
  const padWeightSum = new Float64Array(count)
  const padWeightedElev = new Float64Array(count)
  const padMaxWeight = new Float64Array(count)

  for (const cluster of clustersList) {
    for (const entry of cluster.entries) {
      const b = entry.ring.bounds
      const c0 = clamp(Math.floor((b.x - padApronMm - originMm.x) / cellSizeMm), 0, cols - 1)
      const c1 = clamp(Math.ceil((b.x + b.width + padApronMm - originMm.x) / cellSizeMm), 0, cols - 1)
      const r0 = clamp(Math.floor((b.y - padApronMm - originMm.y) / cellSizeMm), 0, rows - 1)
      const r1 = clamp(Math.ceil((b.y + b.height + padApronMm - originMm.y) / cellSizeMm), 0, rows - 1)

      for (let row = r0; row <= r1; row++) {
        const y = originMm.y + row * cellSizeMm
        for (let col = c0; col <= c1; col++) {
          const i = row * cols + col
          if (lockedWater[i]) continue
          const x = originMm.x + col * cellSizeMm
          const p: PointMm = { x, y }
          if (entry.ring.contains(p, true)) {
            lockedRoom[i] = 1
            height[i] = cluster.relElevationMm
            continue
          }
          if (padApronMm <= 0 || lockedRoom[i]) continue
          const dist = nearestDistanceToRingMm(entry.ring, p, padApronMm)
          if (dist > padApronMm) continue
          const w = smoothstep(1 - dist / padApronMm)
          if (w <= 0) continue
          padWeightSum[i] += w
          padWeightedElev[i] += w * cluster.relElevationMm
          if (w > padMaxWeight[i]) padMaxWeight[i] = w
        }
      }
    }
  }

  for (let i = 0; i < count; i++) {
    if (lockedWater[i] || lockedRoom[i] || padMaxWeight[i] <= 0) continue
    const target = padWeightedElev[i] / padWeightSum[i]
    height[i] = height[i] + (target - height[i]) * padMaxWeight[i]
  }

  // Pin gate threshold anchors outside water and room footprints (oriented along the wall opening)
  for (const anchor of gateAnchors) {
    const r = Math.max(anchor.halfWidthMm, anchor.halfThicknessMm)
    const c0 = clamp(Math.floor((anchor.centerMm.x - r - originMm.x) / cellSizeMm), 0, cols - 1)
    const c1 = clamp(Math.ceil((anchor.centerMm.x + r - originMm.x) / cellSizeMm), 0, cols - 1)
    const r0 = clamp(Math.floor((anchor.centerMm.y - r - originMm.y) / cellSizeMm), 0, rows - 1)
    const r1 = clamp(Math.ceil((anchor.centerMm.y + r - originMm.y) / cellSizeMm), 0, rows - 1)
    for (let row = r0; row <= r1; row++) {
      const y = originMm.y + row * cellSizeMm
      for (let col = c0; col <= c1; col++) {
        const i = row * cols + col
        if (lockedWater[i] || lockedRoom[i]) continue
        const x = originMm.x + col * cellSizeMm
        if (pointInGateAnchor(anchor, { x, y })) {
          lockedGate[i] = 1
          height[i] = anchor.targetRelMm
        }
      }
    }
  }

  // Smooth and slope-relax longitudinal road ribbons
  const allRoomRings = entries.map((e, i) => ({ ring: e.ring, clusterId: entries[find(i)].room.id }))
  for (const road of roads) {
    const segments = measureFluidCenterlineMm(road.centerlineMm)
    const last = segments.at(-1)
    if (!last) continue
    const totalLengthMm = last.distanceMm + last.lengthMm
    if (totalLengthMm < 1) continue

    const stationStepMm = Math.max(100, Math.min(cellSizeMm / 2, 500))
    const stationCount = Math.max(2, Math.round(totalLengthMm / stationStepMm))
    const ds = totalLengthMm / stationCount
    const profile = new Float64Array(stationCount + 1)
    const pinned = new Uint8Array(stationCount + 1)

    let segIdx = 0
    for (let k = 0; k <= stationCount; k++) {
      const s = k === stationCount ? totalLengthMm : k * ds
      while (segIdx < segments.length - 1 && s > segments[segIdx].distanceMm + segments[segIdx].lengthMm + 1e-9) {
        segIdx++
      }
      const seg = segments[segIdx]
      const local = clamp(s - seg.distanceMm, 0, seg.lengthMm)
      const pt: PointMm = {
        x: seg.startMm.x + seg.flow.x * local,
        y: seg.startMm.y + seg.flow.y * local,
      }

      // Pin station if inside/touching water, room footprint, or gate threshold
      if (waterRings.some(w => w.contains(pt, true))) {
        pinned[k] = 1
        profile[k] = sampleBilinearFloat(grid, height, pt.x, pt.y)
        continue
      }
      const hitRoom = allRoomRings.find(r => r.ring.contains(pt, true))
      if (hitRoom) {
        pinned[k] = 1
        profile[k] = clusterMap.get(hitRoom.clusterId)!.relElevationMm
        continue
      }
      const hitGate = gateAnchors.find(g => pointInGateAnchor(g, pt))
      if (hitGate) {
        pinned[k] = 1
        profile[k] = hitGate.targetRelMm
        continue
      }

      profile[k] = sampleBilinearFloat(grid, height, pt.x, pt.y)
    }

    // Gentle smoothing on unpinned road stations
    const scratch = new Float64Array(stationCount + 1)
    for (let pass = 0; pass < 3; pass++) {
      scratch.set(profile)
      for (let k = 1; k < stationCount; k++) {
        if (pinned[k]) continue
        profile[k] = (scratch[k - 1] + 2 * scratch[k] + scratch[k + 1]) / 4
      }
    }

    // Iterative forward+backward slope-bound relaxation enforcing |dz/ds| <= maxRoadGrade
    const maxDelta = maxRoadGrade * ds
    const relaxEdge = (k: number): boolean => {
      const diff = profile[k + 1] - profile[k]
      if (Math.abs(diff) <= maxDelta + 1e-6) return false
      const excess = Math.abs(diff) - maxDelta
      const sign = diff > 0 ? 1 : -1
      const p0 = pinned[k] === 1
      const p1 = pinned[k + 1] === 1
      if (!p0 && !p1) {
        profile[k] += sign * excess * 0.5
        profile[k + 1] -= sign * excess * 0.5
        return true
      } else if (p0 && !p1) {
        profile[k + 1] -= sign * excess
        return true
      } else if (!p0 && p1) {
        profile[k] += sign * excess
        return true
      }
      return false
    }
    for (let pass = 0; pass < relaxPasses; pass++) {
      let relaxed = false
      for (let k = 0; k < stationCount; k++) {
        if (relaxEdge(k)) relaxed = true
      }
      for (let k = stationCount - 1; k >= 0; k--) {
        if (relaxEdge(k)) relaxed = true
      }
      if (!relaxed) break
    }

    // Stamp relaxed road ribbon back onto non-locked heightfield vertices
    const half = road.widthMm / 2
    const shoulderMm = Math.max(cellSizeMm, Math.round(padApronMm * 0.5))
    const reachMm = half + shoulderMm
    const route = spatialIndex(segments, s => segmentBounds(s.startMm, s.endMm))

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of road.centerlineMm) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x > maxX) maxX = p.x
      if (p.y > maxY) maxY = p.y
    }

    const c0 = clamp(Math.floor((minX - reachMm - originMm.x) / cellSizeMm), 0, cols - 1)
    const c1 = clamp(Math.ceil((maxX + reachMm - originMm.x) / cellSizeMm), 0, cols - 1)
    const r0 = clamp(Math.floor((minY - reachMm - originMm.y) / cellSizeMm), 0, rows - 1)
    const r1 = clamp(Math.ceil((maxY + reachMm - originMm.y) / cellSizeMm), 0, rows - 1)

    for (let row = r0; row <= r1; row++) {
      const y = originMm.y + row * cellSizeMm
      for (let col = c0; col <= c1; col++) {
        const i = row * cols + col
        if (lockedWater[i] || lockedRoom[i] || lockedGate[i]) continue
        const x = originMm.x + col * cellSizeMm
        const hit = route.nearest({ x, y }, s => projectFluidCenterlineSegmentMm(s, { x, y }), reachMm + 1)
        if (!hit) continue
        const edgeDist = Math.max(0, hit.separationMm - half)
        if (edgeDist > shoulderMm) continue
        const t = clamp(hit.distanceMm / ds, 0, stationCount)
        const k0 = Math.floor(t)
        const k1 = Math.min(stationCount, k0 + 1)
        const roadTarget = profile[k0] + (profile[k1] - profile[k0]) * (t - k0)
        const w = edgeDist <= 1e-7 ? 1 : smoothstep(1 - edgeDist / shoulderMm)
        height[i] = height[i] + (roadTarget - height[i]) * w
      }
    }
  }

  // Round & clamp output heightfield while preserving exact locked water samples
  const outSamples = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    outSamples[i] = lockedWater[i] ? source[i] : terrainElevation(height[i])
  }
  const heightfield: TerrainHeightfieldV2 = {
    ...grid,
    rleMm: encodeHeightfieldRle(outSamples),
  }

  const clusters: RoomPlinthClusterMm[] = clustersList.map(c => ({
    roomIds: c.roomIds,
    elevationMm: floorDatum + c.relElevationMm,
  }))

  const roomElevationsMm: Record<Id, number> = {}
  for (const c of clustersList) {
    for (const roomId of c.roomIds) {
      roomElevationsMm[roomId] = floorDatum + c.relElevationMm
    }
  }

  // 4. Compute exposed masonry foundations against the newly graded heightfield
  const gradedView: WorldViewV2 = {
    ...view,
    floor: { ...view.floor, heightfield },
  }
  const foundations = computeSlopedFoundationsMm(gradedView, roomElevationsMm, options)

  return { heightfield, clusters, roomElevationsMm, foundations }
}
