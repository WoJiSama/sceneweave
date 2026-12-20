import polygonClipping, { type Polygon } from 'polygon-clipping'
import { pointInPolygonMm, pointInResolvedMask } from '../audience.js'
import { cleanPointsMm, polygonAreaMm2, roundPointMm } from '../drawing.js'
import { clampOpeningOnWall, wallLengthMm } from '../topology.js'
import type {
  Id,
  OpeningV2,
  PathV2,
  PointMm,
  TerrainAreaV2,
  WallV2,
  WorldViewV2,
} from '../world.js'
import { createHeightSamplerMm, type HeightSamplerMm } from './height-sample.js'
import {
  DEFAULT_BRIDGE_WIDTH_DELTA_MM,
  DEFAULT_LOW_FENCE_HEIGHT_MM,
  DEFAULT_STAIR_SLOPE_THRESHOLD,
  type DerivedJunctionV2,
  type DerivedRelationRecordV2,
  type ResolvedRelationsConfigV2,
} from './types.js'
import { clipWaterPolygon, indexWaterBounds, waterBounds, waterPolygons } from './water.js'
import { pointInWaterPolygon, type DerivedWaterRegionV2, type WaterPolygonV2 } from './water-types.js'

// Water crossing & bridge/jetty parameters
const WATER_PROXIMITY_MM = 50
const WATER_SAMPLE_STEP_MM = 50
const WATER_REFINE_TOL_MM = 8
const BRIDGE_MIN_WET_SPAN_MM = 250
const BRIDGE_BANK_EXTEND_MM = 350
const BRIDGE_MERGE_GAP_MM = 450
const JETTY_END_EPSILON_MM = 20
const BRIDGE_MIN_WIDTH_MM = 300
const BRIDGE_RAILING_MIN_SPAN_MM = 1400
const BRIDGE_WATER_CLEARANCE_MM = 180

// Wall archway & low-fence parameters
const WALL_ROAD_PROXIMITY_MM = 50
const WALL_SAMPLE_STEP_MM = 50
const WALL_REFINE_TOL_MM = 5
const ARCH_MERGE_GAP_MM = 500
const ARCH_MIN_PIER_MM = 350
const ARCH_MAX_SPAN_MM = 8500
const ARCH_MULTI_BAY_THRESHOLD_MM = 2800
const ARCH_BAY_TARGET_MM = 2600
const ARCH_BAY_PIER_MM = 300
const ARCH_MIN_WIDTH_MM = 700
const ARCH_MAX_WIDTH_MM = 2600
const ARCH_DEFAULT_HEIGHT_MM = 2400
const ARCH_HEADROOM_MARGIN_MM = 300
const ARCH_MIN_HEIGHT_MM = 400
const ARCH_MIN_PLACED_WIDTH_MM = 500

// Slope stairs DP parameters
const STAIR_MAX_ROAD_WIDTH_MM = 4500
const STAIR_SAMPLE_STEP_MM = 80
const STAIR_MIN_RUN_MM = 400
const STAIR_MIN_RISE_MM = 180
const STAIR_MIN_TREAD_MM = 160
const STAIR_MAX_TREAD_MM = 560
const STAIR_IDEAL_TREAD_MM = 300
const STAIR_IDEAL_RISER_MM = 150
const STAIR_MAX_SAFE_RISER_MM = 185
const STAIR_MIN_STEPS = 2
const STAIR_MAX_STEPS = 64
const STAIR_DP_MAX_NODES = 120

// Road junction parameters
const JUNCTION_MAX_ELEV_DIFF_MM = 200
const JUNCTION_ENDPOINT_PAD_MM = 120
const JUNCTION_MIN_AREA_MM2 = 10_000
const JUNCTION_DISC_SEGMENTS = 12
const JUNCTION_MIN_REACH_MM = 400
const JUNCTION_MAX_REACH_MM = 5000

const EPS = 1e-9

export interface ArcIntervalMm {
  startMm: number
  endMm: number
}

export interface PolylineMetric {
  points: PointMm[]
  cumulativeMm: number[]
  lengthMm: number
}

export interface PathWaterSpanMm {
  startMm: number
  endMm: number
  rawStartMm: number
  rawEndMm: number
  isJetty: boolean
  touchingWaterIds: Id[]
  maxWaterSurfaceMm: number
}

export interface WallRoadCrossingSpanMm {
  startMm: number
  endMm: number
  crossingRoadIds: Id[]
}

export interface WallRoadOpeningPlanMm {
  opening: OpeningV2
  key: string
  sourceRoadIds: Id[]
}

export interface SlopeStairFlightMm {
  startMm: number
  endMm: number
  fromElevationMm: number
  toElevationMm: number
  stepCount: number
  centerlineMm: PointMm[]
}

export interface PathRelationsResult {
  paths: PathV2[]
  walls: WallV2[]
  records: DerivedRelationRecordV2[]
  fenceWallIds: Id[]
  junctions: DerivedJunctionV2[]
}

// ---------------------------------------------------------------------------
// Pure geometry helpers
// ---------------------------------------------------------------------------

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function buildPolylineMetric(points: readonly PointMm[]): PolylineMetric | null {
  const cleaned = cleanPointsMm(points, false)
  if (cleaned.length < 2) return null
  const cumulativeMm = [0]
  let total = 0
  for (let i = 1; i < cleaned.length; i++) {
    total += dist(cleaned[i - 1].x, cleaned[i - 1].y, cleaned[i].x, cleaned[i].y)
    cumulativeMm.push(total)
  }
  if (total <= EPS) return null
  return { points: cleaned, cumulativeMm, lengthMm: total }
}

function samplePolylineAt(metric: PolylineMetric, sMm: number): {
  x: number
  y: number
  tx: number
  ty: number
  segIndex: number
} {
  const { points, cumulativeMm, lengthMm } = metric
  const s = clamp(sMm, 0, lengthMm)
  let lo = 0
  let hi = points.length - 2
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cumulativeMm[mid + 1] < s) lo = mid + 1
    else hi = mid
  }
  const a = points[lo]
  const b = points[lo + 1]
  const segLen = cumulativeMm[lo + 1] - cumulativeMm[lo]
  const t = segLen > EPS ? clamp((s - cumulativeMm[lo]) / segLen, 0, 1) : 0
  const dx = b.x - a.x
  const dy = b.y - a.y
  const invLen = segLen > EPS ? 1 / segLen : 0
  return {
    x: a.x + dx * t,
    y: a.y + dy * t,
    tx: dx * invLen,
    ty: dy * invLen,
    segIndex: lo,
  }
}

function extractSubPolylineMm(metric: PolylineMetric, startMm: number, endMm: number): PointMm[] {
  const s0 = clamp(startMm, 0, metric.lengthMm)
  const s1 = clamp(endMm, 0, metric.lengthMm)
  if (s1 - s0 <= EPS) return []
  const startSample = samplePolylineAt(metric, s0)
  const endSample = samplePolylineAt(metric, s1)
  const raw: PointMm[] = [{ x: startSample.x, y: startSample.y }]
  for (let i = 1; i < metric.points.length - 1; i++) {
    const cum = metric.cumulativeMm[i]
    if (cum > s0 + EPS && cum < s1 - EPS) {
      raw.push(metric.points[i])
    }
  }
  raw.push({ x: endSample.x, y: endSample.y })
  return cleanPointsMm(raw, false)
}

function pointToSegmentClosestMm(px: number, py: number, a: PointMm, b: PointMm): {
  distMm: number
  x: number
  y: number
  t: number
} {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= EPS) {
    return { distMm: dist(px, py, a.x, a.y), x: a.x, y: a.y, t: 0 }
  }
  const t = clamp(((px - a.x) * dx + (py - a.y) * dy) / lenSq, 0, 1)
  const cx = a.x + dx * t
  const cy = a.y + dy * t
  return { distMm: dist(px, py, cx, cy), x: cx, y: cy, t }
}

function pointToPolylineClosestMm(px: number, py: number, metric: PolylineMetric): {
  distMm: number
  sMm: number
  x: number
  y: number
} {
  let bestDist = Infinity
  let bestS = 0
  let bestX = metric.points[0].x
  let bestY = metric.points[0].y
  for (let i = 0; i < metric.points.length - 1; i++) {
    const a = metric.points[i]
    const b = metric.points[i + 1]
    const hit = pointToSegmentClosestMm(px, py, a, b)
    if (hit.distMm < bestDist) {
      bestDist = hit.distMm
      bestX = hit.x
      bestY = hit.y
      const segLen = metric.cumulativeMm[i + 1] - metric.cumulativeMm[i]
      bestS = metric.cumulativeMm[i] + hit.t * segLen
    }
  }
  return { distMm: bestDist, sMm: bestS, x: bestX, y: bestY }
}

function pointToPolygonDistMm(x: number, y: number, polygon: readonly PointMm[]): number {
  if (polygon.length < 3) return Infinity
  if (pointInPolygonMm({ x, y }, polygon as PointMm[])) return 0
  let best = Infinity
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    const d = pointToSegmentClosestMm(x, y, a, b).distMm
    if (d < best) best = d
    if (best === 0) return 0
  }
  return best
}

function waterSearch(waterAreas: readonly TerrainAreaV2[], regions?: readonly DerivedWaterRegionV2[], masks: WorldViewV2['privacyMasks'] = []) {
  const masksNear = masks.length ? indexWaterBounds(masks.map(mask => ({ bounds: waterBounds(mask.outerMm), polygon: clipWaterPolygon(mask) }))) : undefined
  const indexed = indexWaterBounds(regions === undefined
    ? waterAreas.filter(area => area.kind === 'water' && area.polygonMm.length >= 3).flatMap(area => {
      const authored = { outerMm: area.polygonMm, holesMm: [] }
      const masks = masksNear?.(waterBounds(area.polygonMm))
      const pieces = masks?.length ? waterPolygons(polygonClipping.difference(clipWaterPolygon(authored), ...masks.map(item => item.polygon))) : [authored]
      return pieces.map(polygon => ({ polygon, bounds: waterBounds(polygon.outerMm), sourceId: area.id,
        level: area.fluid?.surfaceElevationMm ?? area.elevationMm }))
    })
    : regions.flatMap(region => region.fragments.flatMap(fragment => fragment.polygons.map(polygon => ({
      polygon, bounds: waterBounds(polygon.outerMm), sourceId: fragment.sourceId, level: region.surfaceElevationMm,
    })))))
  return (point: PointMm) => indexed({ minX: point.x - WATER_PROXIMITY_MM, maxX: point.x + WATER_PROXIMITY_MM,
    minY: point.y - WATER_PROXIMITY_MM, maxY: point.y + WATER_PROXIMITY_MM }).filter(({ polygon }) => nearWater(point, polygon))
}

function nearWater(point: PointMm, polygon: WaterPolygonV2): boolean {
  if (pointInWaterPolygon(point, polygon)) return true
  const hole = polygon.holesMm.find(ring => pointInPolygonMm(point, ring))
  if (hole) return hole.some((a, i) => pointToSegmentClosestMm(point.x, point.y, a, hole[(i + 1) % hole.length]).distMm <= WATER_PROXIMITY_MM)
  return pointToPolygonDistMm(point.x, point.y, polygon.outerMm) <= WATER_PROXIMITY_MM
}

function segmentIntersectionPoint(a: PointMm, b: PointMm, c: PointMm, d: PointMm): {
  x: number
  y: number
} | null {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const cdx = d.x - c.x
  const cdy = d.y - c.y
  const denom = abx * cdy - aby * cdx
  const acx = c.x - a.x
  const acy = c.y - a.y

  if (Math.abs(denom) <= 1e-7) {
    // Check collinear overlap
    const cross = acx * aby - acy * abx
    if (Math.abs(cross) > 1e-5 * Math.max(1, Math.hypot(abx, aby))) return null
    const lenSq = abx * abx + aby * aby
    if (lenSq <= EPS) return null
    const t0 = (acx * abx + acy * aby) / lenSq
    const t1 = ((d.x - a.x) * abx + (d.y - a.y) * aby) / lenSq
    const lo = Math.max(0, Math.min(t0, t1))
    const hi = Math.min(1, Math.max(t0, t1))
    if (hi < lo - 1e-7) return null
    const mid = (lo + hi) / 2
    return { x: a.x + abx * mid, y: a.y + aby * mid }
  }

  const t = (acx * cdy - acy * cdx) / denom
  const u = (acx * aby - acy * abx) / denom
  if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    const tc = clamp(t, 0, 1)
    return { x: a.x + abx * tc, y: a.y + aby * tc }
  }
  return null
}

function mergeIntervalsMm(intervals: readonly ArcIntervalMm[], maxGapMm: number): ArcIntervalMm[] {
  if (intervals.length === 0) return []
  const sorted = intervals
    .slice()
    .sort((a, b) => a.startMm - b.startMm || a.endMm - b.endMm)
  const merged: ArcIntervalMm[] = [{ startMm: sorted[0].startMm, endMm: sorted[0].endMm }]
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = sorted[i]
    if (cur.startMm - prev.endMm < maxGapMm) {
      prev.endMm = Math.max(prev.endMm, cur.endMm)
    } else {
      merged.push({ startMm: cur.startMm, endMm: cur.endMm })
    }
  }
  return merged
}

/**
 * Sample a 1D arc-length interval `[0, lengthMm]` and refine every entry/exit
 * transition via binary search to within `toleranceMm` (capped at 10 mm).
 */
export function findPolylineIntervalsMm(
  lengthMm: number,
  predicate: (sMm: number) => boolean,
  options?: {
    stepMm?: number
    toleranceMm?: number
  },
): ArcIntervalMm[] {
  if (!Number.isFinite(lengthMm) || lengthMm <= 0) return []
  const stepMm = Math.max(10, options?.stepMm ?? WATER_SAMPLE_STEP_MM)
  const toleranceMm = Math.max(1, Math.min(10, options?.toleranceMm ?? WATER_REFINE_TOL_MM))

  const refine = (sOut: number, sIn: number): number => {
    let a = sOut
    let b = sIn
    while (Math.abs(b - a) > toleranceMm) {
      const mid = (a + b) / 2
      if (predicate(mid)) b = mid
      else a = mid
    }
    return b
  }

  const samples = Math.max(1, Math.ceil(lengthMm / stepMm))
  const intervals: ArcIntervalMm[] = []
  let prevS = 0
  let prevIn = predicate(0)
  let openStart = prevIn ? 0 : -1

  for (let i = 1; i <= samples; i++) {
    const s = i === samples ? lengthMm : Math.min(lengthMm, i * stepMm)
    const curIn = predicate(s)
    if (!prevIn && curIn) {
      openStart = refine(prevS, s)
    } else if (prevIn && !curIn) {
      const end = refine(s, prevS)
      intervals.push({ startMm: openStart, endMm: end })
      openStart = -1
    }
    prevS = s
    prevIn = curIn
  }

  if (prevIn && openStart >= 0) {
    intervals.push({ startMm: openStart, endMm: lengthMm })
  }

  return intervals
}

// ---------------------------------------------------------------------------
// 1. Path × Water → Auto Bridge & Jetty
// ---------------------------------------------------------------------------

/**
 * Compute bridge/jetty spans along a road polyline against all water polygons.
 */
export function solvePathWaterSpansMm(
  roadCenterlineMm: readonly PointMm[],
  waterAreas: readonly TerrainAreaV2[],
): PathWaterSpanMm[] {
  return solveWaterSpans(roadCenterlineMm, waterSearch(waterAreas))
}

function solveWaterSpans(roadCenterlineMm: readonly PointMm[], waterAt: ReturnType<typeof waterSearch>): PathWaterSpanMm[] {
  const metric = buildPolylineMetric(roadCenterlineMm)
  if (!metric) return []
  const isWet = (sMm: number): boolean => waterAt(samplePolylineAt(metric, sMm)).length > 0

  const rawIntervals = findPolylineIntervalsMm(metric.lengthMm, isWet, {
    stepMm: WATER_SAMPLE_STEP_MM,
    toleranceMm: WATER_REFINE_TOL_MM,
  })

  // Drop tiny grazes < 250mm before bank extension so grazes never sprout bridges.
  const validRaw = rawIntervals.filter(span => span.endMm - span.startMm >= BRIDGE_MIN_WET_SPAN_MM)
  if (validRaw.length === 0) return []

  const startWet = isWet(0)
  const endWet = isWet(metric.lengthMm)

  // Extend valid wet spans onto banks by 350mm (clamped to [0, len]) and merge spans < 450mm apart.
  interface ExtendedSpan {
    startMm: number
    endMm: number
    rawStartMm: number
    rawEndMm: number
  }
  const extended: ExtendedSpan[] = validRaw
    .map(span => ({
      startMm: Math.max(0, span.startMm - BRIDGE_BANK_EXTEND_MM),
      endMm: Math.min(metric.lengthMm, span.endMm + BRIDGE_BANK_EXTEND_MM),
      rawStartMm: span.startMm,
      rawEndMm: span.endMm,
    }))
    .sort((a, b) => a.startMm - b.startMm || a.endMm - b.endMm)

  const merged: ExtendedSpan[] = [extended[0]]
  for (let i = 1; i < extended.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = extended[i]
    if (cur.startMm - prev.endMm < BRIDGE_MERGE_GAP_MM) {
      prev.endMm = Math.max(prev.endMm, cur.endMm)
      prev.rawStartMm = Math.min(prev.rawStartMm, cur.rawStartMm)
      prev.rawEndMm = Math.max(prev.rawEndMm, cur.rawEndMm)
    } else {
      merged.push(cur)
    }
  }

  const result: PathWaterSpanMm[] = []
  for (const span of merged) {
    const touching = new Set<Id>()
    let maxWaterSurfaceMm = -Infinity
    const sampleLen = Math.max(0, span.rawEndMm - span.rawStartMm)
    const count = Math.max(2, Math.ceil(sampleLen / WATER_SAMPLE_STEP_MM) + 1)
    for (let i = 0; i < count; i++) {
      const s = sampleLen === 0 ? span.rawStartMm : span.rawStartMm + (sampleLen * i) / (count - 1)
      const pt = samplePolylineAt(metric, s)
      for (const water of waterAt(pt)) {
        touching.add(water.sourceId)
        maxWaterSurfaceMm = Math.max(maxWaterSurfaceMm, water.level)
      }
    }
    if (touching.size === 0) continue

    const isJetty =
      (span.rawStartMm <= JETTY_END_EPSILON_MM && startWet) ||
      (span.rawEndMm >= metric.lengthMm - JETTY_END_EPSILON_MM && endWet)

    result.push({
      startMm: span.startMm,
      endMm: span.endMm,
      rawStartMm: span.rawStartMm,
      rawEndMm: span.rawEndMm,
      isJetty,
      touchingWaterIds: [...touching].sort(),
      maxWaterSurfaceMm,
    })
  }

  return result
}

function hasOverlappingPath(
  midpoint: PointMm,
  maxDistMm: number,
  candidates: readonly PolylineMetric[],
): boolean {
  for (const candidate of candidates) {
    if (pointToPolylineClosestMm(midpoint.x, midpoint.y, candidate).distMm <= maxDistMm) {
      return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// 2. Path × Wall → Auto Archway & Low-Wall Fence
// ---------------------------------------------------------------------------

/**
 * Compute derived archway openings along a freestanding wall for crossing roads.
 * Does not mutate `wall`.
 */
export function solveWallRoadOpeningsMm(
  wall: WallV2,
  roads: readonly PathV2[],
  options?: {
    ownerWallId?: Id
    keySeqByGroup?: Map<string, number>
  },
): WallRoadOpeningPlanMm[] {
  if (wall.roomIds.length > 0 || wall.autoArchway === false) return []
  const fenceThreshold = wall.autoArchIntent?.lowFenceHeightMm ?? DEFAULT_LOW_FENCE_HEIGHT_MM
  if (wall.heightMm < fenceThreshold) return []

  const wallLen = wallLengthMm(wall)
  if (wallLen < ARCH_MIN_PIER_MM * 2 + ARCH_MIN_WIDTH_MM) return []

  const ownerWallId = options?.ownerWallId ?? wall.id
  const keySeqByGroup = options?.keySeqByGroup ?? new Map<string, number>()

  const dx = wall.endMm.x - wall.startMm.x
  const dy = wall.endMm.y - wall.startMm.y
  const ux = dx / wallLen
  const uy = dy / wallLen

  const roadMetrics = roads
    .filter(p => p.kind === 'road' && p.floorId === wall.floorId)
    .flatMap(road => {
      const metric = buildPolylineMetric(road.centerlineMm)
      return metric ? [{ road, metric, radiusMm: road.widthMm / 2 + WALL_ROAD_PROXIMITY_MM }] : []
    })
  if (roadMetrics.length === 0) return []

  // Collect per-road crossing intervals along wall arc length.
  interface TaggedInterval extends ArcIntervalMm {
    roadIds: Set<Id>
  }
  const rawTagged: TaggedInterval[] = []
  for (const { road, metric, radiusMm } of roadMetrics) {
    const intervals = findPolylineIntervalsMm(
      wallLen,
      s => {
        const px = wall.startMm.x + ux * s
        const py = wall.startMm.y + uy * s
        return pointToPolylineClosestMm(px, py, metric).distMm <= radiusMm
      },
      { stepMm: WALL_SAMPLE_STEP_MM, toleranceMm: WALL_REFINE_TOL_MM },
    )
    for (const iv of intervals) {
      rawTagged.push({ startMm: iv.startMm, endMm: iv.endMm, roadIds: new Set([road.id]) })
    }
  }
  if (rawTagged.length === 0) return []

  rawTagged.sort((a, b) => a.startMm - b.startMm || a.endMm - b.endMm)
  const mergedCrossings: TaggedInterval[] = [rawTagged[0]]
  for (let i = 1; i < rawTagged.length; i++) {
    const prev = mergedCrossings[mergedCrossings.length - 1]
    const cur = rawTagged[i]
    if (cur.startMm - prev.endMm < ARCH_MERGE_GAP_MM) {
      prev.endMm = Math.max(prev.endMm, cur.endMm)
      for (const id of cur.roadIds) prev.roadIds.add(id)
    } else {
      mergedCrossings.push(cur)
    }
  }

  const intent = wall.autoArchIntent
  const style = intent?.style ?? 'archway'
  const archHeightMm = Math.max(
    ARCH_MIN_HEIGHT_MM,
    Math.min(
      wall.heightMm - 100,
      Math.round(intent?.heightMm ?? Math.min(ARCH_DEFAULT_HEIGHT_MM, wall.heightMm - ARCH_HEADROOM_MARGIN_MM)),
    ),
  )
  const packId = intent?.packId !== undefined ? intent.packId : wall.packId

  const workingWall: WallV2 = { ...wall, openings: wall.openings.slice() }
  const pinned = new Set(wall.pinnedRelationKeys ?? [])
  const plans: WallRoadOpeningPlanMm[] = []

  for (const crossing of mergedCrossings) {
    const a = crossing.startMm
    const b = crossing.endMm
    const span = b - a
    if (a < ARCH_MIN_PIER_MM || wallLen - b < ARCH_MIN_PIER_MM || span > ARCH_MAX_SPAN_MM) {
      continue
    }

    const sortedCrossingRoadIds = [...crossing.roadIds].sort()
    const bays: { centerMm: number; widthMm: number }[] = []

    if (span > ARCH_MULTI_BAY_THRESHOLD_MM) {
      const bayCount = Math.ceil(span / ARCH_BAY_TARGET_MM)
      const totalPiers = (bayCount - 1) * ARCH_BAY_PIER_MM
      const computedWidth = Math.floor((span - totalPiers) / bayCount)
      const bayWidth = clamp(
        intent?.widthMm !== undefined ? Math.min(intent.widthMm, computedWidth) : computedWidth,
        ARCH_MIN_WIDTH_MM,
        ARCH_MAX_WIDTH_MM,
      )
      const occupied = bayCount * bayWidth + totalPiers
      const startOffset = a + (span - occupied) / 2
      for (let i = 0; i < bayCount; i++) {
        bays.push({
          centerMm: startOffset + i * (bayWidth + ARCH_BAY_PIER_MM) + bayWidth / 2,
          widthMm: bayWidth,
        })
      }
    } else {
      const desiredWidth = clamp(
        Math.round(intent?.widthMm ?? span),
        ARCH_MIN_WIDTH_MM,
        ARCH_MAX_WIDTH_MM,
      )
      bays.push({
        centerMm: (a + b) / 2,
        widthMm: desiredWidth,
      })
    }

    const roadGroup = sortedCrossingRoadIds.join('+')
    const seqKey = `${ownerWallId}:${roadGroup}`

    for (let bayIndex = 0; bayIndex < bays.length; bayIndex++) {
      const bay = bays[bayIndex]
      const seq = keySeqByGroup.get(seqKey) ?? 0
      keySeqByGroup.set(seqKey, seq + 1)
      const key = `arch:${ownerWallId}:${roadGroup}:${seq}`
      if (pinned.has(key)) continue

      const placement = clampOpeningOnWall(workingWall, bay.centerMm, bay.widthMm)
      if (!placement || placement.widthMm < ARCH_MIN_PLACED_WIDTH_MM) continue

      const opening: OpeningV2 = {
        id: `derived:${key}`,
        wallId: wall.id,
        kind: 'door',
        centerOffsetMm: Math.round(placement.centerOffsetMm),
        widthMm: Math.round(placement.widthMm),
        sillMm: 0,
        heightMm: archHeightMm,
        state: 'open',
        locked: false,
        secret: false,
        revealed: true,
        style,
        blocksSight: false,
        blocksMovement: false,
        ...(packId !== undefined && { packId }),
        ...(intent?.assetRef !== undefined && { assetRef: intent.assetRef }),
      }

      workingWall.openings.push(opening)
      plans.push({ opening, key, sourceRoadIds: sortedCrossingRoadIds })
    }
  }

  return plans
}

// ---------------------------------------------------------------------------
// 3. Path × Slope → DP Curved Hillside Stairs
// ---------------------------------------------------------------------------

function stairStepCost(treadMm: number, riserMm: number): number {
  let cost = 0
  if (treadMm < STAIR_MIN_TREAD_MM) {
    cost += 30 * ((STAIR_MIN_TREAD_MM - treadMm) / 40) ** 2
  } else if (treadMm > STAIR_MAX_TREAD_MM) {
    cost += 30 * ((treadMm - STAIR_MAX_TREAD_MM) / 80) ** 2
  }
  cost += ((treadMm - STAIR_IDEAL_TREAD_MM) / 100) ** 2
  cost += ((riserMm - STAIR_IDEAL_RISER_MM) / 35) ** 2
  if (riserMm > STAIR_MAX_SAFE_RISER_MM) {
    cost += 40 * ((riserMm - STAIR_MAX_SAFE_RISER_MM) / 15) ** 2
  } else if (riserMm < 100) {
    cost += 6 * ((100 - riserMm) / 20) ** 2
  }
  return cost
}

/**
 * Dynamic-programming step-count optimizer for a hillside stair flight.
 * Evaluates partitioning `absRiseMm` and `runMm` into `k ∈ [2, 64]` steps,
 * preferring ~300mm treads and ~150mm risers with heavy penalty above 185mm.
 */
function optimizeStairStepCountDp(
  runMm: number,
  absRiseMm: number,
  elevSamples?: readonly number[],
): number {
  const minK = Math.max(STAIR_MIN_STEPS, Math.min(STAIR_MAX_STEPS, Math.ceil(runMm / STAIR_MAX_TREAD_MM)))
  const maxK = Math.max(minK, Math.min(STAIR_MAX_STEPS, Math.floor(runMm / STAIR_MIN_TREAD_MM)))

  // Search full [2, 64] so even very steep/gentle runs get a valid optimal k.
  let bestK = clamp(Math.round(absRiseMm / STAIR_IDEAL_RISER_MM), STAIR_MIN_STEPS, STAIR_MAX_STEPS)
  let bestScore = Infinity

  for (let k = STAIR_MIN_STEPS; k <= STAIR_MAX_STEPS; k++) {
    const treadMm = runMm / k
    const riserMm = absRiseMm / k
    // DP cumulative cost of k steps (uniform baseline + profile deviation + mild preference inside [minK, maxK])
    let score = stairStepCost(treadMm, riserMm) * (1 + 0.015 * Math.abs(k - (minK + maxK) / 2))
    if (elevSamples && elevSamples.length >= 2) {
      const z0 = elevSamples[0]
      const zEnd = elevSamples[elevSamples.length - 1]
      const dz = zEnd - z0
      if (Math.abs(dz) > EPS) {
        // Penalize mismatch between k quantized risers and the actual terrain profile.
        // Symmetric across forward/reverse orientation even on half-integer tread boundaries.
        let sumSqErr = 0
        const n = elevSamples.length - 1
        for (let i = 0; i <= n; i++) {
          const t = i / n
          const steppedFwd = z0 + (Math.round(t * k) / k) * dz
          const steppedRev = zEnd - (Math.round((1 - t) * k) / k) * dz
          const errFwd = (elevSamples[i] - steppedFwd) / STAIR_IDEAL_RISER_MM
          const errRev = (elevSamples[i] - steppedRev) / STAIR_IDEAL_RISER_MM
          sumSqErr += 0.5 * (errFwd * errFwd + errRev * errRev)
        }
        score += (sumSqErr / (n + 1)) * 0.25
      }
    }
    if (score < bestScore - 1e-12) {
      bestScore = score
      bestK = k
    }
  }

  return bestK
}

/**
 * Given a monotone sloped run sampled symmetrically, use DP over candidate
 * flight intervals `[i, j]` to find the optimal stair flight (or leave the full
 * run if uniform). Guaranteed symmetric when the input array is reversed.
 */
function solveMonotoneRunDp(
  sVals: readonly number[],
  zVals: readonly number[],
  startIdx: number,
  endIdx: number,
): { startIdx: number; endIdx: number; stepCount: number } | null {
  const fullLen = sVals[endIdx] - sVals[startIdx]
  const fullRise = Math.abs(zVals[endIdx] - zVals[startIdx])
  if (fullLen < STAIR_MIN_RUN_MM || fullRise < STAIR_MIN_RISE_MM) return null

  const count = endIdx - startIdx + 1
  if (count <= 2) {
    return {
      startIdx,
      endIdx,
      stepCount: optimizeStairStepCountDp(fullLen, fullRise, [zVals[startIdx], zVals[endIdx]]),
    }
  }

  // Subsample evenly from both ends to preserve exact reversal symmetry.
  let indices: number[]
  if (count <= STAIR_DP_MAX_NODES) {
    indices = Array.from({ length: count }, (_, i) => startIdx + i)
  } else {
    const stride = (count - 1) / (STAIR_DP_MAX_NODES - 1)
    indices = Array.from({ length: STAIR_DP_MAX_NODES }, (_, i) => startIdx + Math.round(i * stride))
  }

  const m = indices.length - 1
  const dir = zVals[endIdx] >= zVals[startIdx] ? 1 : -1

  // Symmetric DP: score each candidate span [i..j] that covers at least 75% of the run
  // with minimum per-step DP cost; prefer full coverage when grade is consistent.
  const centerIdx = m / 2
  let bestScore = Infinity
  let bestI = 0
  let bestJ = m
  let bestK = optimizeStairStepCountDp(fullLen, fullRise, zVals.slice(startIdx, endIdx + 1))

  // Evaluate the full run plus symmetric trim windows if edges flatten out.
  const maxTrim = Math.min(Math.floor(m * 0.15), 4)
  for (let i = 0; i <= maxTrim; i++) {
    for (let j = m - maxTrim; j <= m; j++) {
      if (j <= i) continue
      const ai = indices[i]
      const aj = indices[j]
      const runMm = sVals[aj] - sVals[ai]
      const rise = (zVals[aj] - zVals[ai]) * dir
      if (runMm < STAIR_MIN_RUN_MM || rise < STAIR_MIN_RISE_MM) continue
      const subElev = zVals.slice(ai, aj + 1)
      const k = optimizeStairStepCountDp(runMm, rise, subElev)
      const treadMm = runMm / k
      const riserMm = rise / k
      // Encourage full coverage of the sloped run so stair landings stay flush with terrain.
      const uncoveredRatio = 1 - runMm / fullLen
      const score = stairStepCost(treadMm, riserMm) + uncoveredRatio * 12
      const better =
        score < bestScore - 1e-12 ||
        (Math.abs(score - bestScore) <= 1e-12 && (
          runMm > sVals[indices[bestJ]] - sVals[indices[bestI]] + 1e-9 ||
          Math.abs((i + j) / 2 - centerIdx) < Math.abs((bestI + bestJ) / 2 - centerIdx) - 1e-9
        ))
      if (better) {
        bestScore = score
        bestI = i
        bestJ = j
        bestK = k
      }
    }
  }

  return {
    startIdx: indices[bestI],
    endIdx: indices[bestJ],
    stepCount: bestK,
  }
}

/**
 * Identify sloped runs along a road centerline and optimize DP hillside stairs.
 * Results are symmetric when `road.centerlineMm` is reversed.
 */
export function solvePathSlopeFlightsMm(
  road: PathV2,
  sampler: HeightSamplerMm,
  blockedIntervalsMm: readonly ArcIntervalMm[] = [],
): SlopeStairFlightMm[] {
  if (!sampler.hasHeightfield) return []
  if (road.kind !== 'road' || road.autoStairs === false || road.widthMm > STAIR_MAX_ROAD_WIDTH_MM) {
    return []
  }

  const metric = buildPolylineMetric(road.centerlineMm)
  if (!metric || metric.lengthMm < STAIR_MIN_RUN_MM) return []

  const slopeThreshold = road.autoStairIntent?.slopeThreshold ?? DEFAULT_STAIR_SLOPE_THRESHOLD
  const nSeg = Math.max(2, Math.round(metric.lengthMm / STAIR_SAMPLE_STEP_MM))
  const stepMm = metric.lengthMm / nSeg

  const sVals: number[] = new Array(nSeg + 1)
  const rawZ: number[] = new Array(nSeg + 1)
  const blocked: boolean[] = new Array(nSeg + 1)

  for (let i = 0; i <= nSeg; i++) {
    const s = i === nSeg ? metric.lengthMm : i * stepMm
    sVals[i] = s
    const sample = samplePolylineAt(metric, s)
    // Perpendicular vector for cross-section max (symmetric under tangent negation).
    const acrossX = -sample.ty
    const acrossY = sample.tx
    rawZ[i] = sampler.sampleCrossSectionMaxMm(sample.x, sample.y, acrossX, acrossY, road.widthMm)
    blocked[i] = blockedIntervalsMm.some(iv => s >= iv.startMm - 1 && s <= iv.endMm + 1)
  }

  // Symmetric 3-tap smoothing kernel [0.25, 0.5, 0.25] respecting blocked boundaries.
  const smoothZ: number[] = new Array(nSeg + 1)
  for (let i = 0; i <= nSeg; i++) {
    if (blocked[i]) {
      smoothZ[i] = rawZ[i]
      continue
    }
    const leftOk = i > 0 && !blocked[i - 1]
    const rightOk = i < nSeg && !blocked[i + 1]
    if (leftOk && rightOk) {
      smoothZ[i] = 0.25 * rawZ[i - 1] + 0.5 * rawZ[i] + 0.25 * rawZ[i + 1]
    } else {
      smoothZ[i] = rawZ[i]
    }
  }

  // Symmetric central-difference local slope dz/ds.
  const slopes: number[] = new Array(nSeg + 1).fill(0)
  for (let i = 0; i <= nSeg; i++) {
    if (blocked[i]) {
      slopes[i] = 0
      continue
    }
    const leftOk = i > 0 && !blocked[i - 1]
    const rightOk = i < nSeg && !blocked[i + 1]
    if (leftOk && rightOk) {
      slopes[i] = (smoothZ[i + 1] - smoothZ[i - 1]) / (2 * stepMm)
    } else if (rightOk) {
      slopes[i] = (smoothZ[i + 1] - smoothZ[i]) / stepMm
    } else if (leftOk) {
      slopes[i] = (smoothZ[i] - smoothZ[i - 1]) / stepMm
    }
  }

  // Segment into continuous same-sign runs where |dz/ds| > slopeThreshold.
  const flights: SlopeStairFlightMm[] = []
  let runStart = -1
  let runSign = 0

  const flushRun = (endIdx: number) => {
    if (runStart < 0 || endIdx <= runStart) {
      runStart = -1
      runSign = 0
      return
    }
    const solved = solveMonotoneRunDp(sVals, rawZ, runStart, endIdx)
    if (solved) {
      const startMm = sVals[solved.startIdx]
      const endMm = sVals[solved.endIdx]
      const centerlineMm = extractSubPolylineMm(metric, startMm, endMm)
      if (centerlineMm.length >= 2) {
        flights.push({
          startMm,
          endMm,
          fromElevationMm: Math.round(rawZ[solved.startIdx]),
          toElevationMm: Math.round(rawZ[solved.endIdx]),
          stepCount: solved.stepCount,
          centerlineMm,
        })
      }
    }
    runStart = -1
    runSign = 0
  }

  for (let i = 0; i <= nSeg; i++) {
    const sign = !blocked[i] && Math.abs(slopes[i]) > slopeThreshold ? (slopes[i] > 0 ? 1 : -1) : 0
    if (sign === 0) {
      flushRun(i - 1)
    } else if (runSign === 0) {
      runStart = i
      runSign = sign
    } else if (sign !== runSign) {
      flushRun(i - 1)
      runStart = i
      runSign = sign
    }
  }
  flushRun(nSeg)

  return flights
}

// ---------------------------------------------------------------------------
// 4. Path × Path → Seamless Road Junctions
// ---------------------------------------------------------------------------

function makeDiscPolygon(cx: number, cy: number, radius: number): Polygon {
  const ring: [number, number][] = []
  for (let i = 0; i < JUNCTION_DISC_SEGMENTS; i++) {
    const angle = (i * 2 * Math.PI) / JUNCTION_DISC_SEGMENTS
    ring.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius])
  }
  ring.push([ring[0][0], ring[0][1]])
  return [ring]
}

function makeSegmentQuadPolygon(a: PointMm, b: PointMm, halfWidth: number): Polygon | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len <= EPS) return null
  const nx = (-dy / len) * halfWidth
  const ny = (dx / len) * halfWidth
  const p0: [number, number] = [a.x + nx, a.y + ny]
  const p1: [number, number] = [b.x + nx, b.y + ny]
  const p2: [number, number] = [b.x - nx, b.y - ny]
  const p3: [number, number] = [a.x - nx, a.y - ny]
  return [[p0, p1, p2, p3, p0]]
}

function buildLocalRibbonPolygons(points: readonly PointMm[], widthMm: number): Polygon[] {
  if (points.length < 2 || widthMm <= 0) return []
  const half = widthMm / 2
  const polys: Polygon[] = []
  for (let i = 0; i < points.length; i++) {
    polys.push(makeDiscPolygon(points[i].x, points[i].y, half))
    if (i < points.length - 1) {
      const quad = makeSegmentQuadPolygon(points[i], points[i + 1], half)
      if (quad) polys.push(quad)
    }
  }
  return polys
}

function simplifyCollinearRingMm(ring: readonly PointMm[]): PointMm[] {
  const cleaned = cleanPointsMm(ring, true)
  if (cleaned.length <= 3) return cleaned
  const out: PointMm[] = []
  for (let i = 0; i < cleaned.length; i++) {
    const prev = cleaned[(i - 1 + cleaned.length) % cleaned.length]
    const cur = cleaned[i]
    const next = cleaned[(i + 1) % cleaned.length]
    const cross =
      (BigInt(cur.x) - BigInt(prev.x)) * (BigInt(next.y) - BigInt(cur.y)) -
      (BigInt(cur.y) - BigInt(prev.y)) * (BigInt(next.x) - BigInt(cur.x))
    if (cross !== 0n) out.push(cur)
  }
  return out.length >= 3 ? out : cleaned
}

export interface RoadJunctionPlanMm {
  key: string
  junction: DerivedJunctionV2
  sourcePathIds: Id[]
}

/**
 * Detect intersecting or endpoint-meeting road pairs on similar elevation and
 * merge localized road ribbons via `polygon-clipping` into clean integer-mm polygons.
 */
export function solveRoadJunctionsMm(
  roads: readonly PathV2[],
  floorId: Id,
): RoadJunctionPlanMm[] {
  const eligible = roads
    .filter(p => p.kind === 'road' && p.floorId === floorId && p.widthMm > 0)
    .flatMap(road => {
      const metric = buildPolylineMetric(road.centerlineMm)
      return metric ? [{ road, metric }] : []
    })
  if (eligible.length < 2) return []

  interface Contact {
    x: number
    y: number
    pathIndices: Set<number>
    radiusMm: number
    maxElevMm: number
  }
  const contacts: Contact[] = []

  const addContact = (x: number, y: number, idxA: number, idxB: number) => {
    const roadA = eligible[idxA].road
    const roadB = eligible[idxB].road
    const radiusMm = clamp(
      Math.max(roadA.widthMm, roadB.widthMm) * 0.95,
      JUNCTION_MIN_REACH_MM,
      JUNCTION_MAX_REACH_MM,
    )
    contacts.push({
      x,
      y,
      pathIndices: new Set([idxA, idxB]),
      radiusMm,
      maxElevMm: Math.max(roadA.elevationMm, roadB.elevationMm),
    })
  }

  for (let i = 0; i < eligible.length; i++) {
    const a = eligible[i]
    for (let j = i + 1; j < eligible.length; j++) {
      const b = eligible[j]
      if (Math.abs(a.road.elevationMm - b.road.elevationMm) > JUNCTION_MAX_ELEV_DIFF_MM) {
        continue
      }

      let foundIntersection = false
      for (let sa = 0; sa < a.metric.points.length - 1; sa++) {
        for (let sb = 0; sb < b.metric.points.length - 1; sb++) {
          const hit = segmentIntersectionPoint(
            a.metric.points[sa],
            a.metric.points[sa + 1],
            b.metric.points[sb],
            b.metric.points[sb + 1],
          )
          if (hit) {
            addContact(hit.x, hit.y, i, j)
            foundIntersection = true
          }
        }
      }

      if (!foundIntersection) {
        const threshold = (a.road.widthMm + b.road.widthMm) / 2 + JUNCTION_ENDPOINT_PAD_MM
        const checkEndpoint = (pt: PointMm, target: PolylineMetric) => {
          const hit = pointToPolylineClosestMm(pt.x, pt.y, target)
          if (hit.distMm <= threshold) {
            addContact((pt.x + hit.x) / 2, (pt.y + hit.y) / 2, i, j)
          }
        }
        checkEndpoint(a.metric.points[0], b.metric)
        checkEndpoint(a.metric.points[a.metric.points.length - 1], b.metric)
        checkEndpoint(b.metric.points[0], a.metric)
        checkEndpoint(b.metric.points[b.metric.points.length - 1], a.metric)
      }
    }
  }

  if (contacts.length === 0) return []

  // Cluster nearby contacts into unified 2/3/4-way junctions.
  const visited = new Array<boolean>(contacts.length).fill(false)
  interface Cluster {
    contacts: Contact[]
    pathIndices: Set<number>
    centerX: number
    centerY: number
    reachMm: number
  }
  const clusters: Cluster[] = []

  for (let start = 0; start < contacts.length; start++) {
    if (visited[start]) continue
    visited[start] = true
    const queue = [start]
    const group: Contact[] = []
    const pathIndices = new Set<number>()

    while (queue.length > 0) {
      const idx = queue.shift()!
      const c = contacts[idx]
      group.push(c)
      for (const pi of c.pathIndices) pathIndices.add(pi)

      for (let other = 0; other < contacts.length; other++) {
        if (visited[other]) continue
        const o = contacts[other]
        const mergeDist = Math.max(c.radiusMm, o.radiusMm) * 0.9
        if (
          Math.abs(c.maxElevMm - o.maxElevMm) <= JUNCTION_MAX_ELEV_DIFF_MM &&
          dist(c.x, c.y, o.x, o.y) <= mergeDist
        ) {
          visited[other] = true
          queue.push(other)
        }
      }
    }

    const centerX = group.reduce((s, c) => s + c.x, 0) / group.length
    const centerY = group.reduce((s, c) => s + c.y, 0) / group.length
    const reachMm = clamp(
      Math.max(...group.map(c => c.radiusMm)),
      JUNCTION_MIN_REACH_MM,
      JUNCTION_MAX_REACH_MM,
    )
    clusters.push({ contacts: group, pathIndices, centerX, centerY, reachMm })
  }

  // Deterministic ordering by sorted path IDs then spatial centroid.
  const prepared = clusters
    .map(cluster => {
      const sortedPathIds = [...cluster.pathIndices]
        .map(idx => eligible[idx].road.id)
        .sort()
      return { cluster, sortedPathIds }
    })
    .sort((a, b) => {
      const ka = a.sortedPathIds.join('+')
      const kb = b.sortedPathIds.join('+')
      if (ka !== kb) return ka < kb ? -1 : 1
      if (a.cluster.centerX !== b.cluster.centerX) return a.cluster.centerX - b.cluster.centerX
      return a.cluster.centerY - b.cluster.centerY
    })

  const keyCounts = new Map<string, number>()
  const plans: RoadJunctionPlanMm[] = []

  for (const { cluster, sortedPathIds } of prepared) {
    const patchPolys: Polygon[] = []
    for (const pathIdx of [...cluster.pathIndices].sort((a, b) => a - b)) {
      const { road, metric } = eligible[pathIdx]
      const reach = Math.max(cluster.reachMm, road.widthMm)
      const closest = pointToPolylineClosestMm(cluster.centerX, cluster.centerY, metric)
      const intervals: ArcIntervalMm[] = [
        {
          startMm: Math.max(0, closest.sMm - reach),
          endMm: Math.min(metric.lengthMm, closest.sMm + reach),
        },
      ]
      for (const c of cluster.contacts) {
        if (!c.pathIndices.has(pathIdx)) continue
        const hit = pointToPolylineClosestMm(c.x, c.y, metric)
        intervals.push({
          startMm: Math.max(0, hit.sMm - reach),
          endMm: Math.min(metric.lengthMm, hit.sMm + reach),
        })
      }
      for (const span of mergeIntervalsMm(intervals, 50)) {
        const sub = extractSubPolylineMm(metric, span.startMm, span.endMm)
        patchPolys.push(...buildLocalRibbonPolygons(sub, road.widthMm))
      }
    }

    if (patchPolys.length === 0) continue

    let unioned: ReturnType<typeof polygonClipping.union>
    try {
      const [first, ...rest] = patchPolys
      unioned = polygonClipping.union(first, ...rest)
    } catch {
      continue
    }
    if (unioned.length === 0) continue

    // Pick largest outer ring if multiple fragments exist.
    let bestRing: PointMm[] | null = null
    let bestArea = 0
    for (const poly of unioned) {
      const outer = poly[0]
      if (!outer || outer.length < 4) continue
      const candidate = simplifyCollinearRingMm(
        outer.slice(0, -1).map(([x, y]) => roundPointMm({ x, y })),
      )
      if (candidate.length < 3) continue
      const area = polygonAreaMm2(candidate)
      if (area > bestArea) {
        bestArea = area
        bestRing = candidate
      }
    }

    if (!bestRing || bestArea < JUNCTION_MIN_AREA_MM2) continue

    const participants = [...cluster.pathIndices].map(idx => eligible[idx].road)
    // Primary road for surface styling: widest road, then lexicographically smallest ID.
    const primary = participants.slice().sort((a, b) => {
      if (b.widthMm !== a.widthMm) return b.widthMm - a.widthMm
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })[0]
    const elevationMm = Math.round(Math.max(...participants.map(p => p.elevationMm)))

    const groupKey = sortedPathIds.join('+')
    const seq = keyCounts.get(groupKey) ?? 0
    keyCounts.set(groupKey, seq + 1)
    const key = `junction:${groupKey}:${seq}`

    const junction: DerivedJunctionV2 = {
      id: `derived:${key}`,
      floorId,
      polygonMm: bestRing,
      elevationMm,
      material: primary.material,
      ...(primary.surfaceAssetRef !== undefined && { surfaceAssetRef: primary.surfaceAssetRef }),
      ...(primary.packId !== undefined && { packId: primary.packId }),
      sourcePathIds: sortedPathIds,
    }

    plans.push({ key, junction, sourcePathIds: sortedPathIds })
  }

  return plans
}

// ---------------------------------------------------------------------------
// Top-level Stage 2A Solver
// ---------------------------------------------------------------------------

/**
 * Pure L1 Stage 2A emergent spatial relations solver for paths and walls:
 * 1. Path × Water → auto bridges & jetties (`autoBridge`)
 * 2. Path × Wall → auto archways & low-wall fences (`autoArchway`)
 * 3. Path × Slope → DP curved hillside stairs (`autoSlopeStairs`)
 * 4. Path × Path → seamless merged road junctions (`autoRoadMerge`)
 *
 * Never mutates the input `view`. All emitted coordinates are integer millimetres.
 */
export function solvePathAndWallRelations(
  view: WorldViewV2,
  config: ResolvedRelationsConfigV2,
  options?: { wallSourceIds?: ReadonlyMap<Id, Id>; reservedDoorWalls?: ReadonlySet<Id> },
): PathRelationsResult {
  if (
    !config.enabled ||
    (!config.autoBridge && !config.autoArchway && !config.autoSlopeStairs && !config.autoRoadMerge)
  ) {
    return {
      paths: view.paths,
      walls: view.walls,
      records: [],
      fenceWallIds: [],
      junctions: [],
    }
  }

  const floorId = view.floor.id
  const floorRoads = view.paths.filter(p => p.kind === 'road' && p.floorId === floorId)
  const floorWaters = view.terrainAreas.filter(a => a.kind === 'water' && a.floorId === floorId)
  const effectiveWaters = view.derivedRelations?.waterRegions
  const masks = view.audience === 'player' ? view.privacyMasks : []
  const atWater = waterSearch(floorWaters, effectiveWaters, masks)
  const maskedPolygons = masks.map(clipWaterPolygon)
  const visibleWaterAt: typeof atWater = masks.length
    ? point => masks.some(mask => pointInResolvedMask(mask, point)) ? [] : atWater(point)
    : atWater
  const hasWater = (effectiveWaters ?? floorWaters).length > 0
  const existingBridgeMetrics = view.paths
    .filter(p => p.kind === 'bridge' && p.floorId === floorId)
    .flatMap(p => {
      const m = buildPolylineMetric(p.centerlineMm)
      return m ? [m] : []
    })
  const existingStairMetrics = view.paths
    .filter(p => (p.kind === 'stairs' || p.kind === 'ramp') && p.floorId === floorId)
    .flatMap(p => {
      const m = buildPolylineMetric(p.centerlineMm)
      return m ? [m] : []
    })

  const derivedPaths: PathV2[] = []
  const records: DerivedRelationRecordV2[] = []
  const bridgeBlockedByRoadId = new Map<Id, ArcIntervalMm[]>()

  // 1. Path × Water → Auto Bridge & Jetty
  if (config.autoBridge && hasWater) {
    for (const road of floorRoads) {
      if (road.autoBridge === false) continue
      const metric = buildPolylineMetric(road.centerlineMm)
      if (!metric) continue

      const spans = solveWaterSpans(road.centerlineMm, visibleWaterAt)
      if (spans.length === 0) continue

      const pinned = new Set(road.pinnedRelationKeys ?? [])
      const intent = road.autoBridgeIntent
      const blockedIntervals: ArcIntervalMm[] = []

      for (let spanIndex = 0; spanIndex < spans.length; spanIndex++) {
        const span = spans[spanIndex]
        blockedIntervals.push({ startMm: span.startMm, endMm: span.endMm })

        const key = `bridge:${road.id}:${span.touchingWaterIds.join('+')}:${spanIndex}`
        if (pinned.has(key)) continue

        const midSample = samplePolylineAt(metric, (span.startMm + span.endMm) / 2)
        if (hasOverlappingPath(roundPointMm({ x: midSample.x, y: midSample.y }), road.widthMm, existingBridgeMetrics)) {
          continue
        }

        const centerlineMm = extractSubPolylineMm(metric, span.startMm, span.endMm)
        if (centerlineMm.length < 2) continue

        const spanLen = span.endMm - span.startMm
        const relKind = span.isJetty ? 'path-water-jetty' : 'path-water-bridge'
        const widthMm = Math.max(
          BRIDGE_MIN_WIDTH_MM,
          Math.round(road.widthMm + (intent?.widthDeltaMm ?? DEFAULT_BRIDGE_WIDTH_DELTA_MM)),
        )
        if (maskedPolygons.length && polygonClipping.intersection(buildLocalRibbonPolygons(centerlineMm, widthMm), maskedPolygons).length) continue
        const railing = intent?.railing ?? (!span.isJetty && spanLen >= BRIDGE_RAILING_MIN_SPAN_MM)
        const packId = intent?.packId !== undefined ? intent.packId : road.packId
        const elevationMm = Math.round(
          Math.max(road.elevationMm, span.maxWaterSurfaceMm + BRIDGE_WATER_CLEARANCE_MM),
        )

        const bridgePath: PathV2 = {
          id: `derived:${key}`,
          floorId: road.floorId,
          kind: 'bridge',
          centerlineMm,
          widthMm,
          elevationMm,
          railing,
          material: intent?.material ?? 'bridge-timber',
          visibility: road.visibility,
          ...(packId !== undefined && { packId }),
          ...(road.layerId !== undefined && { layerId: road.layerId }),
          ...(intent?.surfaceAssetRef !== undefined && { surfaceAssetRef: intent.surfaceAssetRef }),
        }

        derivedPaths.push(bridgePath)
        records.push({
          key,
          kind: relKind,
          entityId: bridgePath.id,
          sourceIds: [road.id, ...span.touchingWaterIds],
          intentOwner: { kind: 'path', id: road.id },
          mode: span.isJetty ? 'jetty' : 'arch-bridge',
        })
      }

      if (blockedIntervals.length > 0) {
        bridgeBlockedByRoadId.set(road.id, blockedIntervals)
      }
    }
  }

  // 2. Path × Wall → Auto Archway & Low-Wall Fence
  const fenceWallIds: Id[] = []
  const updatedWallsById = new Map<Id, WallV2>()
  if (config.autoArchway) {
    const archKeySeqByGroup = new Map<string, number>()
    for (const wall of view.walls) {
      if (wall.floorId !== floorId) continue
      if (wall.roomIds.length > 0 || wall.autoArchway === false) continue

      const ownerWallId = options?.wallSourceIds?.get(wall.id) ?? wall.id
      if (options?.reservedDoorWalls?.has(ownerWallId)) continue
      const fenceThreshold = wall.autoArchIntent?.lowFenceHeightMm ?? DEFAULT_LOW_FENCE_HEIGHT_MM
      if (wall.heightMm < fenceThreshold) {
        fenceWallIds.push(wall.id)
        records.push({
          key: `fence:${wall.id}`,
          kind: 'wall-low-fence',
          entityId: wall.id,
          sourceIds: [ownerWallId],
          intentOwner: { kind: 'wall', id: ownerWallId },
        })
        continue
      }

      const plans = solveWallRoadOpeningsMm(wall, floorRoads, {
        ownerWallId,
        keySeqByGroup: archKeySeqByGroup,
      })
      if (plans.length === 0) continue

      updatedWallsById.set(wall.id, {
        ...wall,
        openings: [...wall.openings, ...plans.map(p => p.opening)],
      })
      for (const plan of plans) {
        records.push({
          key: plan.key,
          kind: 'path-wall-archway',
          entityId: plan.opening.id,
          wallId: wall.id,
          sourceIds: [ownerWallId, ...plan.sourceRoadIds],
          intentOwner: { kind: 'wall', id: ownerWallId },
          mode: plan.opening.style,
        })
      }
    }
  }

  // 3. Path × Slope → DP Curved Hillside Stairs
  if (config.autoSlopeStairs && view.floor.heightfield) {
    const sampler = createHeightSamplerMm(view.floor)
    if (sampler.hasHeightfield) {
      for (const road of floorRoads) {
        if (road.autoStairs === false || road.widthMm > STAIR_MAX_ROAD_WIDTH_MM) continue
        const metric = buildPolylineMetric(road.centerlineMm)
        if (!metric) continue

        // Block segments covered by derived bridges/water so stairs don't fight bridges.
        const blocked: ArcIntervalMm[] = [...(bridgeBlockedByRoadId.get(road.id) ?? [])]
        if (hasWater) {
          const waterIntervals = findPolylineIntervalsMm(
            metric.lengthMm,
            s => {
              const pt = samplePolylineAt(metric, s)
              return visibleWaterAt(pt).length > 0
            },
            { stepMm: WATER_SAMPLE_STEP_MM, toleranceMm: WATER_REFINE_TOL_MM },
          )
          blocked.push(...waterIntervals)
        }
        // Also block explicit bridges overlapping this road.
        for (const bm of existingBridgeMetrics) {
          const explicitBridgeIntervals = findPolylineIntervalsMm(
            metric.lengthMm,
            s => {
              const pt = samplePolylineAt(metric, s)
              return pointToPolylineClosestMm(pt.x, pt.y, bm).distMm <= road.widthMm
            },
            { stepMm: WATER_SAMPLE_STEP_MM, toleranceMm: WATER_REFINE_TOL_MM },
          )
          blocked.push(...explicitBridgeIntervals)
        }

        const flights = solvePathSlopeFlightsMm(road, sampler, mergeIntervalsMm(blocked, 50))
        if (flights.length === 0) continue

        const pinned = new Set(road.pinnedRelationKeys ?? [])
        const intent = road.autoStairIntent
        const packId = intent?.packId !== undefined ? intent.packId : road.packId

        for (let flightIndex = 0; flightIndex < flights.length; flightIndex++) {
          const flight = flights[flightIndex]
          const key = `stairs:${road.id}:${flightIndex}`
          if (pinned.has(key)) continue

          const midSample = samplePolylineAt(metric, (flight.startMm + flight.endMm) / 2)
          if (hasOverlappingPath(roundPointMm({ x: midSample.x, y: midSample.y }), road.widthMm, existingStairMetrics)) {
            continue
          }

          const stairPath: PathV2 = {
            id: `derived:${key}`,
            floorId: road.floorId,
            kind: 'stairs',
            centerlineMm: flight.centerlineMm,
            widthMm: road.widthMm,
            elevationMm: Math.min(flight.fromElevationMm, flight.toElevationMm),
            fromElevationMm: flight.fromElevationMm,
            toElevationMm: flight.toElevationMm,
            stepCount: flight.stepCount,
            railing: intent?.railing ?? false,
            material: intent?.material ?? 'stone-floor',
            visibility: road.visibility,
            ...(packId !== undefined && { packId }),
            ...(road.layerId !== undefined && { layerId: road.layerId }),
            ...(intent?.surfaceAssetRef !== undefined && { surfaceAssetRef: intent.surfaceAssetRef }),
          }

          derivedPaths.push(stairPath)
          records.push({
            key,
            kind: 'path-slope-stairs',
            entityId: stairPath.id,
            sourceIds: [road.id],
            intentOwner: { kind: 'path', id: road.id },
            mode: 'dp-stairs',
          })
        }
      }
    }
  }

  // 4. Path × Path → Seamless Road Junctions
  const junctions: DerivedJunctionV2[] = []
  if (config.autoRoadMerge && floorRoads.length >= 2) {
    const junctionPlans = solveRoadJunctionsMm(floorRoads, floorId)
    for (const plan of junctionPlans) {
      junctions.push(plan.junction)
      records.push({
        key: plan.key,
        kind: 'path-path-junction',
        entityId: plan.junction.id,
        sourceIds: plan.sourcePathIds,
        intentOwner: { kind: 'path', id: plan.sourcePathIds[0] },
        mode: 'merged-junction',
      })
    }
  }

  const walls = updatedWallsById.size > 0
    ? view.walls.map(wall => updatedWallsById.get(wall.id) ?? wall)
    : view.walls

  const paths = derivedPaths.length > 0
    ? [...view.paths, ...derivedPaths]
    : view.paths

  return {
    paths,
    walls,
    records,
    fenceWallIds,
    junctions,
  }
}
