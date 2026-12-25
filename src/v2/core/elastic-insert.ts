import polygonClipping, { type Polygon } from 'polygon-clipping'
import { boundsOfPointsMm, ringsOverlap, wallsConflict } from './assembly-geometry.js'
import { createPublicSegmentClipper, filterWorldForAudience, pointInPolygonMm, pointInResolvedMask } from './audience.js'
import { mapBuildingOverridePositions } from './building-attributes.js'
import { districtGround, seamIntact } from './district.js'
import { polygonAreaTwiceBigInt, signedTwiceAreaBigInt } from './district-geometry.js'
import { cleanPointsMm, isSimplePolylineMm, isSimpleRingMm, roundPointMm } from './drawing.js'
import { expandedBoundsMm } from './floor-bounds.js'
import { getTokenFootprintMm } from './map-token.js'
import { cloneJsonDocument } from './safe-json.js'
import { onRingBoundary } from './spatial/privacy.js'
import { getTacticalGrid } from './tactical-grid.js'
import { createWorldIdAllocator } from './topology.js'
import { parseWorldEdit } from './validate.js'
import { hasNonZeroHeightfield, measurePathDeckMm } from './world.js'
import type {
  FloorV2, Id, MaterialCategory, PathV2, PointMm, PropV2, RoofSpecV2, TerrainAreaV2, WorldDocumentV2, WorldViewV2,
} from './world.js'

export type ElasticInsertAxis = 'x' | 'y'
export type ElasticPushMode = 'symmetric' | 'push-positive' | 'push-negative'

export interface ElasticScopeBoundsMm {
  x: number
  y: number
  width: number
  height: number
}

export interface ElasticInsertRequest {
  floorId: Id
  scopePolygonMm: PointMm[]
  /** y 推挤时切口为 y = f(x)，x 推挤时交换两轴。 */
  axis: ElasticInsertAxis
  cutCurveMm: PointMm[]
  insertGapMm: number
  pushMode?: ElasticPushMode
  externalLinks?: readonly {
    id: Id
    floorId: Id
    kind: 'door' | 'point'
    openingId?: Id
    pointMm?: PointMm
  }[]
  extendCrossingRoads?: boolean
  fillCompatibleGround?: boolean
  groundMaterial?: MaterialCategory
}

export interface BoundaryPort {
  kind: 'road' | 'water' | 'ground'
  side: 'negative' | 'positive' | 'shear-min' | 'shear-max'
  pointMm: PointMm
  /** 朝空腔内的接续方向，单位向量放大 1000 后取整。 */
  directionMm: PointMm
  widthMm?: number
  material?: MaterialCategory
  elevationMm: number
  sourceId: Id
}

export interface ElasticInsertMetrics {
  negativeShiftMm: number
  positiveShiftMm: number
  newCavityAreaMm2: bigint
  floorAreaDeltaMm2: bigint
  unassignedMarginAreaMm2: bigint
  movedEntityCount: number
}

export type ElasticInsertRejectCode =
  | 'invalid-floor' | 'invalid-scope' | 'non-strip-scope' | 'invalid-gap'
  | 'invalid-cut' | 'non-monotonic-cut' | 'cut-not-spanning'
  | 'unsupported-terrain' | 'unsupported-spatial' | 'inseparable-structure'
  | 'shared-road-conflict' | 'shear-water-conflict' | 'mask-conflict'
  | 'external-link-conflict' | 'post-move-collision' | 'stationary-relation-changed'
  | 'locked-layer'

type Rejection = { ok: false; code: ElasticInsertRejectCode; reason: string; conflictIds?: Id[] }

export type ElasticInsertResult = Rejection | {
  ok: true
  doc: WorldDocumentV2
  cavityPolygonMm: PointMm[]
  ports: BoundaryPort[]
  metrics: ElasticInsertMetrics
  cavityGroundId?: Id
}

function reject(code: ElasticInsertRejectCode, reason: string, ...ids: Id[]): Rejection {
  return { ok: false, code, reason, ...(ids.length && { conflictIds: [...new Set(ids)] }) }
}

function safe(p: PointMm): boolean {
  return Number.isSafeInteger(p?.x) && Number.isSafeInteger(p?.y)
}

function validBounds(b: ElasticScopeBoundsMm): boolean {
  return safe(b) && b.width > 0 && b.height > 0 &&
    [b.width, b.height, b.x + b.width, b.y + b.height].every(Number.isSafeInteger)
}

function turn(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x))
}

const transverse = (axis: ElasticInsertAxis) => axis === 'y' ? 'x' : 'y'
const extent = (b: ElasticScopeBoundsMm, axis: ElasticInsertAxis) => axis === 'x' ? b.width : b.height

export function validateStripScopeMm(scopePolygonMm: readonly PointMm[], axis: ElasticInsertAxis):
  Rejection | { ok: true; bounds: ElasticScopeBoundsMm; polygonMm: PointMm[] } {
  const invalid = reject('invalid-scope', '作用范围须为安全整数毫米的简单无孔多边形。')
  if ((axis !== 'x' && axis !== 'y') || !Array.isArray(scopePolygonMm) || !scopePolygonMm.every(safe)) return invalid
  const polygonMm = scopePolygonMm.slice()
  const last = polygonMm.at(-1)
  if (last && last.x === polygonMm[0].x && last.y === polygonMm[0].y) polygonMm.pop()
  if (!isSimpleRingMm(polygonMm, 0)) return invalid
  const bounds = boundsOfPointsMm(polygonMm)!
  if (!validBounds(bounds)) return invalid

  // 仅检查截面连通会放过 L 形。统一环向后禁止反角，且两条剪切边都必须有正长度。
  if (signedTwiceAreaBigInt(polygonMm) < 0n) polygonMm.reverse()
  const u = transverse(axis), n = polygonMm.length
  if (polygonMm.some((p, i) => turn(p, polygonMm[(i + 1) % n], polygonMm[(i + 2) % n]) < 0n)
    || [bounds[u], bounds[u] + extent(bounds, u)].some(edge => polygonMm.filter(p => p[u] === edge).length < 2)) {
    return reject('non-strip-scope', '请选择无凹口且两侧有完整剪切边的连续条带，不能使用 L 形或 U 形。')
  }
  return { ok: true, bounds, polygonMm }
}

export function validateMonotonicCutMm(bounds: ElasticScopeBoundsMm, axis: ElasticInsertAxis, curve: readonly PointMm[]):
  Rejection | { ok: true; cutCurveMm: PointMm[] } {
  if (!validBounds(bounds) || (axis !== 'x' && axis !== 'y')) return reject('invalid-scope', '作用范围或推挤轴无效。')
  if (!Array.isArray(curve) || curve.length < 2 || !curve.every(safe)) {
    return reject('invalid-cut', '切口至少需要两个安全整数毫米点。')
  }
  const u = transverse(axis)
  const line = curve.slice()
  if (line[0][u] > line.at(-1)![u]) line.reverse()
  if (line.some((p, i) => i && p[u] <= line[i - 1][u])) {
    return reject('non-monotonic-cut', '切口必须严格单调贯穿，不能回钩、折返或自交。')
  }
  if (line[0][u] !== bounds[u] || line.at(-1)![u] !== bounds[u] + extent(bounds, u)) {
    return reject('cut-not-spanning', '切口两端须分别落在条带两侧。')
  }
  if (line.some(p => p[axis] <= bounds[axis] || p[axis] >= bounds[axis] + extent(bounds, axis))) {
    return reject('invalid-cut', '切口不能越过或贴住条带的推挤端。')
  }
  return { ok: true, cutCurveMm: line }
}

type Side = 'negative' | 'positive'
type Location = Side | 'outside' | 'shear' | 'cross' | 'seam'
interface Strip {
  axis: ElasticInsertAxis
  scope: PointMm[]
  line: PointMm[]
  negative: PointMm[]
  positive: PointMm[]
  shifts: Record<Side, number>
  cavity: PointMm[]
}

function move(axis: ElasticInsertAxis, delta: number) {
  return (p: PointMm): PointMm => {
    const q = { ...p, [axis]: p[axis] + delta }
    if (!safe(q)) throw new RangeError('平移后坐标超出安全整数毫米范围。')
    return q
  }
}

function prepareStrip(floor: FloorV2, request: ElasticInsertRequest): Strip | Rejection {
  const { axis, insertGapMm: gap, pushMode = 'symmetric' } = request
  const scope = validateStripScopeMm(request.scopePolygonMm, axis)
  if (!scope.ok) return scope
  const b = floor.boundsMm
  if (!validBounds(b) || scope.polygonMm.some(p => p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height)) {
    return reject('invalid-scope', '条带必须位于当前矩形楼层内。', floor.id)
  }
  if (!Number.isSafeInteger(gap) || gap <= 0 || !['symmetric', 'push-positive', 'push-negative'].includes(pushMode)) {
    return reject('invalid-gap', '请选择有效推挤方式并输入正整数毫米间距。')
  }
  const negative = pushMode === 'push-negative' ? -gap : pushMode === 'push-positive' ? 0 : 0 - Math.floor(gap / 2)
  const shifts = { negative, positive: gap + negative }
  if (!Number.isSafeInteger(b[axis] + negative) || !Number.isSafeInteger(b[axis] + extent(b, axis) + shifts.positive)
    || !Number.isSafeInteger(extent(b, axis) + gap)) return reject('invalid-gap', '扩图后将超出安全整数毫米范围。')

  const cut = validateMonotonicCutMm(scope.bounds, axis, request.cutCurveMm)
  if (!cut.ok) return cut
  const line = cut.cutCurveMm
  // 凸条带的端点恰在两条剪切边上。先归并共线细分，再沿两个外弧闭合，
  // 无须延长切口到区外，在安全整数极值处也无需构造额外的越界坐标。
  const u = transverse(axis), outer = scope.polygonMm.filter((p, i, all) =>
    turn(all[(i + all.length - 1) % all.length], p, all[(i + 1) % all.length]) !== 0n)
  const sides = edges(outer)
  for (const [a, b] of sides) {
    if (a[u] !== b[u] && line.some(p => turn(a, b, p) <= 0n)) {
      return reject('invalid-cut', '切口须在实际条带内部贯穿，不能碰触斜边或端角。')
    }
  }
  const start = sides.findIndex(([a, b]) => a[u] === b[u] && a[u] === line[0][u])
  const end = sides.findIndex(([a, b]) => a[u] === b[u] && a[u] === line.at(-1)![u])
  const arc = (from: number, to: number) => from < to ? outer.slice(from + 1, to + 1)
    : [...outer.slice(from + 1), ...outer.slice(0, to + 1)]
  const left = [...line, ...arc(end, start)], right = [...line.slice().reverse(), ...arc(start, end)]
  const [positive, neg] = axis === 'y' ? [left, right] : [right, left]
  const cavity = [...line.map(move(axis, shifts.positive)), ...line.map(move(axis, negative)).reverse()]
  return { axis, scope: scope.polygonMm, line, negative: neg, positive, shifts, cavity }
}

function inside(p: PointMm, ring: PointMm[]) {
  return pointInPolygonMm(p, ring) || onRingBoundary(p, ring)
}

function locatePoint(s: Strip, p: PointMm): Location {
  const a = inside(p, s.negative), b = inside(p, s.positive)
  return a && b ? 'seam' : a ? 'negative' : b ? 'positive' : 'outside'
}

function locateRing(s: Strip, ring: PointMm[]): Location {
  // 凸条带只须检查端点即可证明整体包含。切线可以绕入占地，不能只比较顶点的侧别。
  if (!ring.every(p => inside(p, s.scope))) return ringsOverlap(ring, s.scope) ? 'shear' : 'outside'
  const a = ringsOverlap(ring, s.negative), b = ringsOverlap(ring, s.positive)
  return a && b ? 'cross' : a ? 'negative' : b ? 'positive' : 'seam'
}

function sharedEdge(a: PointMm[], b: PointMm[]) {
  const segments = edges(b)
  return edges(a).some(([p, q]) => segments.some(([r, t]) => contact(p, q, r, t).length === 2))
}

function edges(ring: PointMm[]): [PointMm, PointMm][] {
  return ring.map((p, i) => [p, ring[(i + 1) % ring.length]])
}

// 先用整数行列式判交。共线段返回重叠区间，点交返回单个参数，避免在曲线采样点重复切路。
function contact(a: PointMm, b: PointMm, c: PointMm, d: PointMm): number[] {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
    || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return []
  const abC = turn(a, b, c), abD = turn(a, b, d)
  if (abC * abD > 0n) return []
  const cdA = turn(c, d, a), cdB = turn(c, d, b)
  if (cdA * cdB > 0n) return []
  if (cdA !== cdB) return [Number(cdA) / Number(cdA - cdB)]
  if (abC !== 0n) return []
  const u = a.x !== b.x ? 'x' : 'y'
  if (a[u] === b[u]) return []
  const t = (c[u] - a[u]) / (b[u] - a[u]), v = (d[u] - a[u]) / (b[u] - a[u])
  const lo = Math.max(0, Math.min(t, v)), hi = Math.min(1, Math.max(t, v))
  return lo > hi ? [] : lo === hi ? [lo] : [lo, hi]
}

function at(a: PointMm, b: PointMm, t: number): PointMm {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function locateSegment(s: Strip, a: PointMm, b: PointMm): Location {
  const cuts = [0, 1]
  for (const [c, d] of edges(s.scope)) cuts.push(...contact(a, b, c, d))
  for (let i = 1; i < s.line.length; i++) cuts.push(...contact(a, b, s.line[i - 1], s.line[i]))
  cuts.sort((u, v) => u - v)
  const places = new Set<Location>()
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i] !== cuts[i - 1]) places.add(locatePoint(s, at(a, b, (cuts[i] + cuts[i - 1]) / 2)))
  }
  if (places.has('outside')) return places.size === 1 ? 'outside' : 'shear'
  if (places.has('negative') && places.has('positive')) return 'cross'
  return places.has('negative') ? 'negative' : places.has('positive') ? 'positive' : 'seam'
}

function deck(path: PathV2): PointMm[] {
  const corners = measurePathDeckMm(path)?.corners ?? []
  return [...corners.map(c => c.left), ...corners.map(c => c.right).reverse()]
}

function box(center: PointMm, width: number, depth: number, angle: number): PointMm[] {
  const r = angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({
    x: center.x + (i * c * width - j * s * depth) / 2,
    y: center.y + (i * s * width + j * c * depth) / 2,
  }))
}

function footprint(doc: Pick<WorldDocumentV2, 'grid'>, prop: PropV2) {
  const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, getTacticalGrid(doc)) : prop.sizeMm
  const scale = prop.scale ?? 1
  return box(prop.positionMm, width * scale, depth * scale, prop.rotationDeg)
}

function spatialConflict(doc: WorldDocumentV2, floor: FloorV2, s: Strip): Rejection | undefined {
  const here = (item: { floorId: Id }) => item.floorId === floor.id
  if (floor.terrainDomain === 'patches' || hasNonZeroHeightfield(floor.heightfield)) {
    return reject('unsupported-terrain', '浮岛和非零起伏高度场暂不支持弹性插块。', floor.id)
  }
  // 同时检查原范围和最终占地，避免将平地上的建筑推到洞口或围护体内。
  const zones = [s.scope, s.negative.map(move(s.axis, s.shifts.negative)),
    s.positive.map(move(s.axis, s.shifts.positive)), s.cavity]
  const touches = (ring: PointMm[], closed = true) => zones.some(zone =>
    ring.some(p => inside(p, zone)) || (closed && zone.some(p => inside(p, ring))) ||
    edges(zone).some(([a, b]) => ring.some((p, i) => (i > 0 || closed) &&
      contact(a, b, ring[(i + ring.length - 1) % ring.length], p).length > 0)))
  for (const cliff of doc.escarpments ?? []) {
    if (here(cliff) && touches(cliff.guideMm, !!cliff.closed)) {
      return reject('unsupported-terrain', '条带与崖壁相交，暂不支持迁移。', cliff.id)
    }
  }
  for (const cut of doc.excavations ?? []) {
    if ((here(cut) || cut.terrainFloorId === floor.id) && touches(cut.polygonMm)) {
      return reject('unsupported-spatial', '条带涉及洞腔或其地表宿主。', cut.id)
    }
  }
  for (const item of doc.enclosures ?? []) {
    if (!here(item)) continue
    const { centerMm: p, shape } = item
    const hit = shape.kind === 'dome' ? zones.some(zone => inside(p, zone) || edges(zone).some(([a, b]) => {
      const dx = b.x - a.x, dy = b.y - a.y
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)
      const q = at(a, b, Math.max(0, Math.min(1, t)))
      return Math.hypot(p.x - q.x, p.y - q.y) <= shape.radiusMm
    })) : touches(box(p, shape.widthMm, shape.kind === 'vault' ? shape.lengthMm : shape.depthMm, item.rotationDeg).map(roundPointMm))
    if (hit) return reject('unsupported-spatial', '条带与围护体相交。', item.id)
  }
  const rooms = new Set(doc.rooms.filter(here).map(r => r.id))
  for (const path of doc.paths) {
    const link = path.stairConnection
    if (link && (here(path) || rooms.has(link.toRoomId) || rooms.has(link.fromRoomId))) {
      return reject('unsupported-spatial', '当前楼层有跨层楼梯依赖。', path.id, link.fromRoomId, link.toRoomId)
    }
  }
}

// 以世界原点为基准就近取整，半毫米统一朝正向，反转道路也得到同一交点。
function crossingPoint(s: Strip, a: PointMm, b: PointMm): PointMm | undefined {
  let hit: { n: bigint; d: bigint } | undefined
  for (let i = 1; i < s.line.length; i++) {
    const c = s.line[i - 1], e = s.line[i]
    if (!contact(a, b, c, e).length) continue
    const n = turn(c, e, a), d = n - turn(c, e, b)
    if (d === 0n || (hit && hit.n * d !== n * hit.d)) return
    hit = d < 0n ? { n: -n, d: -d } : { n, d }
  }
  if (!hit) return
  const { n, d } = hit
  const coordinate = (u: ElasticInsertAxis) => {
    const numerator = BigInt(a[u]) * (d - n) + BigInt(b[u]) * n
    const remainder = ((numerator % d) + d) % d
    return Number((numerator - remainder) / d + (2n * remainder >= d ? 1n : 0n))
  }
  return { x: coordinate('x'), y: coordinate('y') }
}

function extendRoad(s: Strip, path: PathV2): PointMm[] | undefined {
  const points = path.centerlineMm, a = points[0], b = points.at(-1)!
  const start = locatePoint(s, a), end = locatePoint(s, b)
  if (path.kind !== 'road' || !isSimplePolylineMm(points) || points.some(p => turn(a, b, p) !== 0n)
    || (start !== 'negative' && start !== 'positive') || (end !== 'negative' && end !== 'positive') || start === end) return
  const p = crossingPoint(s, a, b)
  if (!p) return
  const from = move(s.axis, s.shifts[start]), to = move(s.axis, s.shifts[end])
  const result = cleanPointsMm([
    ...points.filter(q => locatePoint(s, q) === start).map(from),
    from(p), to(p),
    ...points.filter(q => locatePoint(s, q) === end).map(to),
  ], false)
  if (isSimplePolylineMm(result)) return result
}

function unit(x: number, y: number): PointMm {
  const scale = 1000 / Math.hypot(x, y)
  return roundPointMm({ x: x * scale, y: y * scale })
}

/** 只接收玩家投影。按真实共边长度累计材质，曲线加采样点不会增加投票权。 */
function boundaryContacts(view: WorldViewV2, ring: PointMm[]) {
  const ports: BoundaryPort[] = []
  const weights = new Map<MaterialCategory, number>()
  const half = ring.length / 2, winding = signedTwiceAreaBigInt(ring) > 0n ? 1 : -1
  const clip = createPublicSegmentClipper(view.privacyMasks)
  const masked = (p: PointMm) => view.privacyMasks.some(mask => pointInResolvedMask(mask, p))
  const surfaces = view.terrainAreas.map(area => ({
    area, segments: edges(area.polygonMm), sameWinding: (signedTwiceAreaBigInt(area.polygonMm) > 0n) === (winding > 0),
  })).sort(({ area: a }, { area: b }) => Number(b.kind === 'water') - Number(a.kind === 'water')
    || b.priority - a.priority || b.elevationMm - a.elevationMm)
  const seen = new Set<string>()
  for (const [i, [a, b]] of edges(ring).entries()) {
    const side: BoundaryPort['side'] = i < half - 1 ? 'positive' : i === half - 1 ? 'shear-max'
      : i < ring.length - 1 ? 'negative' : 'shear-min'
    const dx = b.x - a.x, dy = b.y - a.y
    const directionMm = unit(-dy * winding, dx * winding)
    const spans: { lo: number; hi: number; area: TerrainAreaV2 }[] = []
    for (const { area, segments, sameWinding } of surfaces) {
      for (const [c, d] of segments) {
        // 邻地内部须在空腔外侧，排除仅点触、近邻和已填入的空腔本身。
        if (((d.x - c.x) * dx + (d.y - c.y) * dy > 0) === sameWinding) continue
        const span = contact(a, b, c, d)
        if (span.length === 2) spans.push({ lo: span[0], hi: span[1], area })
      }
    }
    // 与地表采样的优先级一致。底层草地被街坊覆盖的部分不重复计权。
    const ends = [...new Set(spans.flatMap(({ lo, hi }) => [lo, hi]))].sort((x, y) => x - y)
    for (let j = 1; j < ends.length; j++) {
      const lo = ends[j - 1], hi = ends[j]
      const area = spans.find(span => span.lo <= lo && span.hi >= hi)?.area
      if (!area) continue
      for (const [p, q] of clip(at(a, b, lo), at(a, b, hi))) {
        const pointMm = roundPointMm(at(p, q, 0.5))
        const length = Math.hypot(p.x - q.x, p.y - q.y)
        if (!length || masked(pointMm)) continue
        ports.push({ kind: area.kind, side, pointMm, directionMm, widthMm: Math.max(1, Math.round(length)),
          material: area.material, elevationMm: area.fluid?.surfaceElevationMm ?? area.elevationMm, sourceId: area.id })
        if (area.kind === 'ground') weights.set(area.material, (weights.get(area.material) ?? 0) + length)
      }
    }
    for (const road of view.paths) {
      if (road.kind !== 'road') continue
      for (let j = 1; j < road.centerlineMm.length; j++) {
        const c = road.centerlineMm[j - 1], d = road.centerlineMm[j]
        const hit = contact(a, b, c, d)
        if (hit.length !== 1) continue
        const exterior = turn(a, b, c) * BigInt(winding) < 0n ? c : turn(a, b, d) * BigInt(winding) < 0n ? d : undefined
        if (!exterior) continue
        const junction = at(a, b, hit[0])
        const pointMm = roundPointMm(junction)
        const hasPublicApproach = clip(junction, exterior).some(([p, q]) =>
          Math.hypot(p.x - junction.x, p.y - junction.y) <= 1e-6
          && Math.hypot(p.x - q.x, p.y - q.y) > 1e-6 && !masked(at(p, q, 0.5)))
        if (!hasPublicApproach) continue
        const key = JSON.stringify([road.id, side, pointMm])
        if (seen.has(key) || masked(pointMm)) continue
        seen.add(key)
        const sign = exterior === c ? 1 : -1
        ports.push({ kind: 'road', side, pointMm, directionMm: unit((d.x - c.x) * sign, (d.y - c.y) * sign),
          widthMm: road.widthMm, material: road.material, elevationMm: road.elevationMm, sourceId: road.id })
      }
    }
  }
  const material = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'ground-grass'
  return { ports, material }
}

/** 插块按两条等长链区分推挤侧。普通嫁接环只依赖接触点和朝内法线。 */
export function extractPublicBoundaryPorts(doc: WorldDocumentV2, floorId: Id, cavityPolygonMm: PointMm[]): BoundaryPort[] {
  if (!cavityPolygonMm.every(safe) || !isSimpleRingMm(cavityPolygonMm, 0)) return []
  return boundaryContacts(filterWorldForAudience(doc, 'player', floorId), cavityPolygonMm).ports
}

const delta = (s: Strip, place: Location) =>
  place === 'outside' ? 0 : place === 'negative' || place === 'positive' ? s.shifts[place] : undefined

function checkLinks(doc: WorldDocumentV2, request: ElasticInsertRequest, s: Strip): Rejection | undefined {
  for (const link of request.externalLinks ?? []) {
    if (link.floorId !== request.floorId) continue
    if (link.kind === 'door') {
      if (!doc.walls.some(w => w.floorId === link.floorId && w.openings.some(o => o.id === link.openingId && o.kind === 'door'))) {
        return reject('external-link-conflict', '跨图入口未指向本层有效的门。', link.id, ...(link.openingId ? [link.openingId] : []))
      }
    } else if (!link.pointMm || !safe(link.pointMm) || delta(s, locatePoint(s, link.pointMm)) !== 0 || pointInPolygonMm(link.pointMm, s.cavity)) {
      return reject('external-link-conflict', '固定跨图落点会被移动或落入新空腔。', link.id)
    }
  }
}

// 无绑定的地表允许裁成静止和两侧三部分。地区、地基和水体不能走这条路径。
function splitGround(s: Strip, area: TerrainAreaV2, allocate: (kind: string) => Id): TerrainAreaV2[] | undefined {
  const polygon = (points: PointMm[]): Polygon => [points.map(p => [p.x, p.y])]
  const source = polygon(area.polygonMm)
  const fragments: { polygonMm: PointMm[]; size: bigint; shift: number }[] = []
  for (const place of ['outside', 'negative', 'positive'] as const) {
    const pieces = place === 'outside' ? polygonClipping.difference(source, polygon(s.scope))
      : polygonClipping.intersection(source, polygon(s[place]))
    for (const piece of pieces) {
      if (piece.length !== 1) return
      const polygonMm = cleanPointsMm(piece[0].map(([x, y]) => ({ x, y })), true)
      if (!isSimpleRingMm(polygonMm, 0)) return
      fragments.push({ polygonMm, size: polygonAreaTwiceBigInt(polygonMm), shift: delta(s, place)! })
    }
  }
  if (fragments.reduce((sum, part) => sum + part.size, 0n) !== polygonAreaTwiceBigInt(area.polygonMm)) return
  fragments.sort((a, b) => a.size > b.size ? -1 : a.size < b.size ? 1 : 0)
  return fragments.map(({ polygonMm, shift }, i) => {
    const part = { ...area, id: i ? allocate('ground-fragment') : area.id, polygonMm: polygonMm.map(move(s.axis, shift)) }
    if (i) delete part.mapLabel
    return part
  })
}

interface Motion {
  shifts: Map<Id, number>
  roads: Map<Id, PointMm[]>
  fragments: Map<Id, TerrainAreaV2[]>
  changed: Set<Id>
}

function collectMotion(doc: WorldDocumentV2, request: ElasticInsertRequest, s: Strip, allocate: (kind: string) => Id):
  Motion | Rejection {
  const here = (item: { floorId: Id }) => item.floorId === request.floorId
  const layers = new Map(doc.layers?.map(layer => [layer.id, layer]))
  const districts = doc.districts?.filter(here) ?? []
  const bound = new Set(districts.flatMap(d => [d.areaId, ...d.members.flatMap(m => m.entityId ? [m.entityId] : [])]))
  const shifts = new Map<Id, number>(), roads = new Map<Id, PointMm[]>(), fragments = new Map<Id, TerrainAreaV2[]>()
  const locked = new Map<Id, Id>()
  const graph = new Map<Id, Set<Id>>()
  const connect = (id: Id, other?: Id) => {
    if (!other) return
    if (!graph.has(id)) graph.set(id, new Set())
    if (!graph.has(other)) graph.set(other, new Set())
    graph.get(id)!.add(other)
    graph.get(other)!.add(id)
  }
  const register = (item: { id: Id; floorId: Id; layerId?: Id; spaceId?: Id }) => {
    const layer = item.layerId && layers.get(item.layerId)
    if (layer) {
      connect(item.id, layer.assemblyId)
      if (layer.locked) locked.set(item.id, layer.id)
    }
    connect(item.id, item.spaceId)
    if (!here(item)) shifts.set(item.id, 0)
  }
  const conflict = (...ids: Id[]) => reject('inseparable-structure', '切口或剪切边会拆开同一结构，请调整条带或切口。', ...ids)
  const objects = [...doc.rooms, ...doc.walls, ...doc.props, ...doc.lights, ...doc.notes,
    ...doc.paths, ...doc.terrainAreas, ...doc.privacyMasks]
  for (const item of objects) register(item)

  for (const room of doc.rooms) {
    connect(room.id, room.buildingId)
    connect(room.id, room.bakedWaterGroup)
    connect(room.id, room.storeySection?.sourceRoomId)
    if (!here(room)) continue
    const shift = delta(s, locateRing(s, room.polygonMm))
    if (shift === undefined) return conflict(room.id)
    shifts.set(room.id, shift)
  }
  for (const building of doc.buildings) {
    for (const id of building.roomIds) connect(building.id, id)
    if (!here(building)) shifts.set(building.id, 0)
  }
  for (const wall of doc.walls.filter(here)) {
    for (const id of wall.roomIds) connect(wall.id, id)
    connect(wall.id, wall.buildingId)
    const place = locateSegment(s, wall.startMm, wall.endMm)
    // 贴着剪切边的外墙由房间决定归属。共墙的两间房均参与下方的连通分量校验。
    if (wall.roomIds.length && (place === 'seam' || (place !== 'shear' && edges(s.scope).some(([a, b]) =>
      turn(a, b, wall.startMm) === 0n && turn(a, b, wall.endMm) === 0n)))) continue
    const shift = delta(s, place)
    if (shift === undefined) return conflict(wall.id, ...wall.roomIds)
    shifts.set(wall.id, shift)
  }
  for (const item of [...doc.props, ...doc.lights, ...doc.notes].filter(here)) {
    if ('roomId' in item) connect(item.id, item.roomId)
    if ('bakedJoinGroup' in item) connect(item.id, item.bakedJoinGroup)
    const place = 'sizeMm' in item ? locateRing(s, footprint(doc, item)) : locatePoint(s, item.positionMm)
    const shift = delta(s, place)
    if (shift === undefined) return conflict(item.id)
    shifts.set(item.id, shift)
  }
  for (const mask of doc.privacyMasks.filter(here)) {
    const shift = delta(s, locateRing(s, mask.polygonMm))
    if (shift === undefined) return reject('mask-conflict', '玩家遮罩跨越切缝或条带边界，无法安全归属。', mask.id)
    shifts.set(mask.id, shift)
  }
  for (const area of doc.terrainAreas.filter(here)) {
    connect(area.id, area.bakedWaterGroup)
    const place = locateRing(s, area.polygonMm)
    const shift = delta(s, place)
    if (place !== 'outside' && area.groundSupport && area.groundSupport.mode !== 'grounded') {
      return reject('unsupported-terrain', '暂不支持推挤带独立支撑的地表。', area.id)
    }
    if (shift !== undefined) {
      shifts.set(area.id, shift)
    } else if (area.kind === 'water') {
      return reject('shear-water-conflict', '连续水域跨越切口或剪切边，暂不支持改道。', area.id)
    } else {
      if (bound.has(area.id) || graph.has(area.id)) return conflict(area.id)
      const parts = splitGround(s, area, allocate)
      if (!parts?.length) return reject('inseparable-structure', '地表无法无孔且等面积地切分至整数毫米。', area.id)
      fragments.set(area.id, parts)
    }
  }

  // 相接的两片水面即使各自完全位于一侧，也不能撕开共同岸线。
  const waters = doc.terrainAreas.filter(a => here(a) && a.kind === 'water')
  for (const a of waters) {
    if (!shifts.get(a.id)) continue
    for (const b of waters) {
      if (shifts.get(a.id) !== shifts.get(b.id) && sharedEdge(a.polygonMm, b.polygonMm)) {
        return reject('shear-water-conflict', '推挤会拉开连续水面。', a.id, b.id)
      }
    }
  }
  for (const path of doc.paths.filter(here)) {
    const owners = districts.filter(d => d.roadId === path.id)
    const ring = deck(path)
    if (!ring.length) return conflict(path.id)
    const place = locateRing(s, ring)
    const shift = delta(s, place)
    if (owners.length > 1 && (shift !== 0 || owners.some(d => shifts.get(d.areaId)))) {
      return reject('shared-road-conflict', '道路被多个地区共用，无法独立平移或续接。', path.id, ...owners.map(d => d.areaId))
    }
    if (shift !== undefined) shifts.set(path.id, shift)
    else {
      const line = place === 'cross' && request.extendCrossingRoads !== false && extendRoad(s, path)
      if (!line) return conflict(path.id)
      roads.set(path.id, line)
    }
  }
  for (const district of districts) {
    if (district.domain?.kind === 'outline') {
      const shift = delta(s, locateRing(s, district.domain.polygonMm))
      if (shift === undefined) return conflict(district.areaId)
      shifts.set(district.areaId, shift)
    }
    for (const member of district.members) connect(district.areaId, member.entityId)
    if (!district.roadId) continue
    if (!roads.has(district.roadId)) connect(district.areaId, district.roadId)
    else if (district.roadAnchorMm && delta(s, locatePoint(s, district.roadAnchorMm)) !== shifts.get(district.areaId)) {
      return conflict(district.areaId, district.roadId)
    }
  }
  for (const group of doc.assemblies ?? []) {
    register({ ...group, layerId: group.editLayerId })
    connect(group.id, group.parentId)
    if (!here(group)) continue
    const shift = delta(s, locatePoint(s, group.anchorMm))
    if (shift === undefined) return conflict(group.id)
    shifts.set(group.id, shift)
  }

  // 几何决定已知位移，建筑、贴边墙和层级组继承唯一的分量位移，不能按遍历顺序覆盖。
  const visited = new Set<Id>()
  for (const root of graph.keys()) {
    if (visited.has(root)) continue
    const group = new Set([root])
    const values = new Set<number>()
    for (const id of group) {
      visited.add(id)
      for (const other of graph.get(id)!) group.add(other)
      const offset = shifts.get(id)
      if (offset !== undefined) values.add(offset)
    }
    if (values.size > 1 || [...group].some(id => roads.has(id) || fragments.has(id))) return conflict(...group)
    const [shift = 0] = values
    for (const id of group) shifts.set(id, shift)
  }
  const changed = new Set<Id>([...roads.keys(), ...fragments.keys()])
  for (const { id } of [...objects, ...doc.buildings, ...doc.assemblies ?? []]) {
    if (shifts.get(id)) changed.add(id)
  }
  for (const [id, layer] of locked) {
    if (changed.has(id)) return reject('locked-layer', '移动或续接涉及锁定图层。', id, layer)
  }
  // 外立面覆盖项和烟囱保存的是绝对坐标。位于共享边上的附件随宿主，其余必须同侧。
  const attached = (id: Id, p?: PointMm) => !p || onRingBoundary(p, s.scope)
    || delta(s, locatePoint(s, p)) === (shifts.get(id) ?? 0)
  for (const building of doc.buildings.filter(here)) {
    if (!attached(building.id, building.roof.chimneyPositionMm)) return conflict(building.id)
    const profile = building.profile
    if (!profile) continue
    for (const overrides of [profile, ...Object.values(profile.roomOverrides ?? {})]) {
      for (const item of overrides.attachmentOverrides ?? []) {
        if (!item.deleted && !attached(building.id, item.positionMm)) return conflict(building.id, item.id)
      }
    }
  }
  for (const room of doc.rooms.filter(here)) {
    if (!attached(room.id, room.frontage?.roof.chimneyPositionMm)) return conflict(room.id)
  }
  return { shifts, roads, fragments, changed }
}

function applyMotion(doc: WorldDocumentV2, s: Strip, motion: Motion, floorId: Id): WorldDocumentV2 {
  const next = cloneJsonDocument(doc)
  const { shifts, fragments, roads } = motion
  const translate = (id: Id) => move(s.axis, shifts.get(id) ?? 0)
  const roof = (value: RoofSpecV2, shift: (p: PointMm) => PointMm) =>
    value.chimneyPositionMm ? { ...value, chimneyPositionMm: shift(value.chimneyPositionMm) } : value
  for (const building of next.buildings) {
    if (!shifts.get(building.id)) continue
    const shift = translate(building.id)
    building.roof = roof(building.roof, shift)
    if (building.profile) building.profile = mapBuildingOverridePositions(building.profile, shift)
  }
  for (const room of next.rooms) {
    if (!shifts.get(room.id)) continue
    const shift = translate(room.id)
    room.polygonMm = room.polygonMm.map(shift)
    if (room.tower) room.tower = { ...room.tower, centerMm: shift(room.tower.centerMm) }
    if (room.frontage) room.frontage = { ...room.frontage, roof: roof(room.frontage.roof, shift) }
  }
  for (const wall of next.walls) {
    if (!shifts.get(wall.id)) continue
    const shift = translate(wall.id)
    wall.startMm = shift(wall.startMm)
    wall.endMm = shift(wall.endMm)
  }
  for (const item of [...next.props, ...next.lights, ...next.notes]) {
    if (shifts.get(item.id)) item.positionMm = translate(item.id)(item.positionMm)
  }
  for (const mask of next.privacyMasks) {
    if (shifts.get(mask.id)) mask.polygonMm = mask.polygonMm.map(translate(mask.id))
  }
  for (const path of next.paths) {
    if (roads.has(path.id)) path.centerlineMm = roads.get(path.id)!
    else if (shifts.get(path.id)) path.centerlineMm = path.centerlineMm.map(translate(path.id))
  }
  next.terrainAreas = next.terrainAreas.flatMap(area => {
    const parts = fragments.get(area.id)
    if (parts) return parts
    if (!shifts.get(area.id)) return [area]
    const shift = translate(area.id)
    area.polygonMm = area.polygonMm.map(shift)
    if (area.fluid) {
      const fluid = { ...area.fluid }
      if (fluid.centerlineMm) fluid.centerlineMm = fluid.centerlineMm.map(shift)
      if (fluid.bankOverrides) fluid.bankOverrides = fluid.bankOverrides.map(o => ({
        ...o, start: { ...o.start, pointMm: shift(o.start.pointMm) }, end: { ...o.end, pointMm: shift(o.end.pointMm) },
      }))
      area.fluid = fluid
    }
    return [area]
  })
  for (const district of next.districts ?? []) {
    if (!shifts.get(district.areaId)) continue
    const shift = translate(district.areaId)
    district.anchorMm = shift(district.anchorMm)
    if (district.domain?.kind === 'outline') district.domain.polygonMm = district.domain.polygonMm.map(shift)
    for (const m of district.members) {
      if (m.clearedAnchorMm) m.clearedAnchorMm = shift(m.clearedAnchorMm)
      if (m.seamEdgeMm) m.seamEdgeMm = [shift(m.seamEdgeMm[0]), shift(m.seamEdgeMm[1])]
    }
    if (district.roadAnchorMm) district.roadAnchorMm = shift(district.roadAnchorMm)
  }
  for (const group of next.assemblies ?? []) {
    if (shifts.get(group.id)) group.anchorMm = translate(group.id)(group.anchorMm)
  }
  const floor = next.floors.find(f => f.id === floorId)!
  for (const stroke of [...floor.environmentPaint ?? [], ...floor.nature?.strokes ?? []]) {
    const offsets = new Set(stroke.pointsMm.map(p => delta(s, locatePoint(s, p))))
    if (offsets.size === 1 && !offsets.has(undefined)) stroke.pointsMm = stroke.pointsMm.map(move(s.axis, [...offsets][0]!))
  }
  return next
}

function checkRoadExtensions(before: WorldDocumentV2, doc: WorldDocumentV2, floorId: Id, motion: Motion, s: Strip): Rejection | undefined {
  if (!motion.roads.size) return
  const here = (item: { floorId: Id }) => item.floorId === floorId
  const hosts = [
    ...doc.rooms.filter(here).map(item => ({ id: item.id, ring: item.polygonMm })),
    ...doc.privacyMasks.filter(here).map(item => ({ id: item.id, ring: item.polygonMm })),
    ...doc.props.filter(here).map(item => ({ id: item.id, ring: footprint(doc, item) })),
    ...doc.walls.filter(here).map(wall => {
      const { startMm: a, endMm: b, thicknessMm } = wall
      return { id: wall.id, ring: box(at(a, b, 0.5), Math.hypot(b.x - a.x, b.y - a.y), thicknessMm,
        Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI) }
    }),
  ]
  const polygon = (points: PointMm[]): Polygon => [points.map(({ x, y }) => [x, y])]
  for (const road of doc.paths.filter(item => motion.roads.has(item.id))) {
    const ring = deck(road), original = deck(before.paths.find(item => item.id === road.id)!)
    const addedByShift = new Map<number, ReturnType<typeof polygonClipping.difference>>()
    for (const host of hosts) {
      if (!ringsOverlap(ring, host.ring)) continue
      const shift = motion.shifts.get(host.id) ?? 0
      if (!addedByShift.has(shift)) {
        const translated = original.map(point => ({ ...point, [s.axis]: point[s.axis] + shift }))
        addedByShift.set(shift, polygonClipping.difference(polygon(ring), polygon(translated)))
      }
      const added = addedByShift.get(shift)!
      if (added.length && polygonClipping.intersection(added, polygon(host.ring)).length) {
        return reject('post-move-collision', '道路续接会增加与墙体、遮罩或物件的重叠。', road.id, host.id)
      }
    }
  }
}

function collision(doc: WorldDocumentV2, floorId: Id, motion: Motion, s: Strip): Rejection | undefined {
  const here = (item: { floorId: Id }) => item.floorId === floorId
  const offset = (id: Id) => motion.shifts.get(id) ?? 0
  const conflict = (a: Id, b: Id) => reject('post-move-collision', '推挤后占地或墙体发生碰撞。', a, b)
  const walls = doc.walls.filter(here)
  for (const a of walls) {
    if (!offset(a.id)) continue
    for (const b of walls) {
      if (offset(a.id) !== offset(b.id) && (wallsConflict(a, b) || wallsConflict(b, a))) return conflict(a.id, b.id)
    }
  }
  const footprints = [
    ...doc.rooms.filter(here).map(r => ({ id: r.id, ring: r.polygonMm, kind: 'room' })),
    ...doc.props.filter(here).map(p => ({ id: p.id, ring: footprint(doc, p), kind: 'prop' })),
    ...doc.privacyMasks.filter(here).map(m => ({ id: m.id, ring: m.polygonMm, kind: 'mask' })),
    ...doc.terrainAreas.filter(a => here(a) && a.kind === 'water').map(a => ({ id: a.id, ring: a.polygonMm, kind: 'water' })),
    ...doc.paths.filter(here).map(p => ({ id: p.id, ring: deck(p), kind: 'path' })),
  ].map(item => ({ ...item, bounds: boundsOfPointsMm(item.ring)! })).sort((a, b) => a.bounds.x - b.bounds.x)
  for (const [i, a] of footprints.entries()) {
    if (!motion.changed.has(a.id) && ringsOverlap(a.ring, s.cavity)) {
      return reject('post-move-collision', '新空腔会覆盖条带外的静止占地。', a.id)
    }
    for (let j = i + 1; j < footprints.length; j++) {
      const b = footprints[j]
      if (b.bounds.x >= a.bounds.x + a.bounds.width) break
      if (b.bounds.y >= a.bounds.y + a.bounds.height || a.bounds.y >= b.bounds.y + b.bounds.height) continue
      if (offset(a.id) === offset(b.id) && !motion.roads.has(a.id) && !motion.roads.has(b.id)) continue
      if (a.kind === 'path' || b.kind === 'path') {
        if (motion.roads.has(a.id) || motion.roads.has(b.id)) continue
        // 水路交叉由派生桥梁护栏检查，不把路口当成建筑碰撞。
        const other = a.kind === 'path' ? b : a
        if (other.kind !== 'room' && other.kind !== 'mask') continue
      }
      if (a.kind === 'mask' && b.kind === 'mask') continue
      if (ringsOverlap(a.ring, b.ring)) return conflict(a.id, b.id)
    }
  }
}

function stationaryRelations(view: WorldViewV2, changed: Set<Id>) {
  const placements = new Map<string, Id[]>()
  for (const record of view.derivedRelations?.records ?? []) {
    const { kind, wallId, sourceIds, intentOwner, entityId } = record
    let geometry
    if (kind === 'room-road-door' || kind === 'path-wall-archway') {
      if (changed.has(intentOwner.id)) continue
      const wall = view.walls.find(w => w.id === wallId)
      const door = wall?.openings.find(o => o.id === entityId)
      geometry = [wallId, wall?.startMm, wall?.endMm, door?.centerOffsetMm, door?.widthMm]
    } else if (kind === 'path-water-bridge' || kind === 'path-water-jetty') {
      if (sourceIds.every(id => changed.has(id))) continue
      const bridge = view.paths.find(p => p.id === entityId)
      geometry = [bridge?.centerlineMm, bridge?.widthMm, bridge?.elevationMm]
    } else continue
    const ids = [...sourceIds, ...(wallId ? [wallId] : [])]
    placements.set(JSON.stringify([kind, ids, geometry]), ids)
  }
  return placements
}

function changedRelation(before: WorldViewV2, after: WorldViewV2, changed: Set<Id>): Rejection | undefined {
  const a = stationaryRelations(before, changed), b = stationaryRelations(after, changed)
  for (const [key, ids] of [...a, ...b]) {
    if (!a.has(key) || !b.has(key)) return reject('stationary-relation-changed', '静止邻块的自动门洞或桥梁将发生变化。', ...ids)
  }
}

function publicBounds(view: WorldViewV2, motion: Motion, cavity: PointMm[]) {
  const ids = new Set(motion.changed)
  for (const parts of motion.fragments.values()) for (const part of parts) ids.add(part.id)
  const points = cavity.slice()
  const add = (p: PointMm) => {
    if (!view.privacyMasks.some(mask => pointInResolvedMask(mask, p))) points.push(p)
  }
  for (const item of [...view.rooms, ...view.terrainAreas]) if (ids.has(item.id)) item.polygonMm.forEach(add)
  for (const wall of view.walls) if (ids.has(wall.id)) {
    add(wall.startMm)
    add(wall.endMm)
  }
  for (const path of view.paths) if (ids.has(path.id)) deck(path).forEach(add)
  for (const prop of view.props) if (ids.has(prop.id)) footprint(view, prop).forEach(add)
  for (const item of [...view.lights, ...view.notes]) if (ids.has(item.id)) add(item.positionMm)
  const bounds = boundsOfPointsMm(points)
  if (!bounds) return view.floor.boundsMm
  const { x, y, width, height } = bounds
  return expandedBoundsMm(view.floor.boundsMm, [{ x, y }, { x: x + width, y: y + height }])
}

/** Recheck after the injected filler adds connecting roads or houses. */
export function checkCavityRelations(before: WorldDocumentV2, after: WorldDocumentV2, floorId: Id) {
  if (!after.relations?.enabled || (before.paths === after.paths && before.rooms === after.rooms)) return
  const previous = new Set([...before.rooms, ...before.paths, ...before.terrainAreas].map(item => item.id))
  const additions = new Set([...after.rooms, ...after.paths, ...after.terrainAreas].map(item => item.id).filter(id => !previous.has(id)))
  return changedRelation(filterWorldForAudience(before, 'player', floorId), filterWorldForAudience(after, 'player', floorId), additions)
}

const areaOf = (bounds: ElasticScopeBoundsMm) => BigInt(bounds.width) * BigInt(bounds.height)

/** 只构造一次最终世界。调用者可用 WorldStore.replaceDocument 单步提交整个计划。 */
export function planElasticInsert(doc: WorldDocumentV2, request: ElasticInsertRequest, reserved?: ReadonlySet<Id>): ElasticInsertResult {
  const { floorId } = request
  const floor = doc.floors.find(f => f.id === floorId)
  if (!floor) return reject('invalid-floor', '找不到要插块的楼层。', floorId)
  const strip = prepareStrip(floor, request)
  if ('ok' in strip) return strip
  const blocked = spatialConflict(doc, floor, strip) ?? checkLinks(doc, request, strip)
  if (blocked) return blocked

  try {
    const allocate = createWorldIdAllocator(doc, reserved)
    const motion = collectMotion(doc, request, strip, allocate)
    if ('ok' in motion) return motion
    const next = applyMotion(doc, strip, motion, floorId)
    const hit = checkRoadExtensions(doc, next, floorId, motion, strip) ?? collision(next, floorId, motion, strip)
    if (hit) return hit

    // filterWorldForAudience 在隐私投影后调用 resolveWorldRelations，含未揭示暗门的占位信息。
    // 不可对已派生的墙、桥再次求解，否则会丢失占位或重复生成。
    const before = filterWorldForAudience(doc, 'player', floorId)
    const moved = filterWorldForAudience(next, 'player', floorId)
    const { ports, material } = boundaryContacts(moved, strip.cavity)
    const target = next.floors.find(f => f.id === floorId)!
    if (moved.floor.id === floorId) target.boundsMm = publicBounds(moved, motion, request.fillCompatibleGround === false ? [] : strip.cavity)
    for (const district of next.districts ?? []) {
      if (district.floorId !== floorId || !district.members.some(member => member.seamHeld)) continue
      const area = districtGround(next, district)
      if (!area) continue
      for (const member of district.members) {
        if (member.seamEdgeMm && !seamIntact(next, area, member.seamEdgeMm)) {
          delete member.seamHeld
          delete member.seamEdgeMm
        }
      }
    }
    let cavityGroundId: Id | undefined
    if (request.fillCompatibleGround !== false) {
      cavityGroundId = allocate('elastic-ground')
      next.terrainAreas.push({
        id: cavityGroundId, kind: 'ground', floorId, polygonMm: strip.cavity, elevationMm: floor.elevationMm,
        material: request.groundMaterial ?? material, priority: 1, visibility: 'public',
      })
    }
    const result = parseWorldEdit(doc, next)
    const after = filterWorldForAudience(result, 'player', floorId)
    const relation = changedRelation(before, after, motion.changed)
    if (relation) return relation
    const newCavityAreaMm2 = polygonAreaTwiceBigInt(strip.cavity) / 2n
    const floorAreaDeltaMm2 = areaOf(target.boundsMm) - areaOf(floor.boundsMm)
    const unassignedMarginAreaMm2 = floorAreaDeltaMm2 > newCavityAreaMm2 ? floorAreaDeltaMm2 - newCavityAreaMm2 : 0n
    return {
      ok: true, doc: result, cavityPolygonMm: strip.cavity, ports, ...(cavityGroundId && { cavityGroundId }),
      metrics: {
        negativeShiftMm: strip.shifts.negative, positiveShiftMm: strip.shifts.positive,
        newCavityAreaMm2, floorAreaDeltaMm2, unassignedMarginAreaMm2,
        movedEntityCount: motion.changed.size,
      },
    }
  } catch (error) {
    if (error instanceof RangeError) return reject('invalid-gap', '移动后坐标超出安全整数毫米范围。')
    return reject('inseparable-structure', '无法安全分割占地或通过完整世界校验，请调整范围。', floorId)
  }
}
