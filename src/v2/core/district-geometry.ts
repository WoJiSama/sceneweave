import polygonClipping, { type MultiPolygon, type Polygon } from 'polygon-clipping'
import { cleanPointsMm, isSimplePolylineMm, isSimpleRingMm } from './drawing.js'
import type { PointMm } from './world.js'

type Points = readonly PointMm[]
export const MIN_DISTRICT_PIECE_AREA_MM2 = 100_000n

export interface DistrictGeometryOptions {
  minPieceAreaMm2?: bigint
}

export interface SplitOptions extends DistrictGeometryOptions {
  /** 默认无损。显式关闭时允许将斜边折到量化点，仍校验修订后外环的完整覆盖。 */
  strictCoverage?: boolean
}

type Rejection<Code extends string> = { ok: false; code: Code; reason: string }
type GeometryRejectCode = 'invalid-min-area' | 'piece-too-small' | 'invalid-result' | 'coverage-mismatch' | 'clipping-failed'
export type SplitRejectCode = GeometryRejectCode | 'invalid-polygon' | 'invalid-curve' | 'boundary-overlap'
  | 'crossing-count' | 'not-through' | 'off-boundary' | 'collapsed-seam'
export type MergeRejectCode = GeometryRejectCode | 'invalid-polygon' | 'overlap' | 'no-shared-edge' | 'disconnected' | 'hole'
export type TransferRejectCode = GeometryRejectCode | 'invalid-source' | 'invalid-target' | 'invalid-lasso' | 'overlap'
  | 'empty-transfer' | 'non-integer-intersection' | 'empty-source' | 'source-disconnected' | 'source-hole'
  | 'target-disconnected' | 'target-hole'

export type SplitResult = Rejection<SplitRejectCode> | {
  ok: true
  pieceA: PointMm[]
  pieceB: PointMm[]
  sharedSeamMm: PointMm[]
  intersections: [PointMm, PointMm]
}
export type MergeResult = Rejection<MergeRejectCode> | { ok: true; polygonMm: PointMm[] }
export type TransferResult = Rejection<TransferRejectCode> | {
  ok: true
  sourceMm: PointMm[]
  targetMm: PointMm[]
  /** 凹区与套索的交集可有多块，源区和目标区各自仍须连通。 */
  transferredMm: PointMm[][]
}

function reject<C extends string>(code: C, reason: string): Rejection<C> {
  return { ok: false, code, reason }
}

function minTwiceArea(options: DistrictGeometryOptions): bigint | undefined {
  const min = options.minPieceAreaMm2 ?? MIN_DISTRICT_PIECE_AREA_MM2
  return typeof min === 'bigint' && min >= 0n ? 2n * min : undefined
}

export function signedTwiceAreaBigInt(ring: Points): bigint {
  let area = 0n
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    area += BigInt(a.x) * BigInt(b.y) - BigInt(a.y) * BigInt(b.x)
  }
  return area
}

export function polygonAreaTwiceBigInt(ring: Points): bigint {
  const area = signedTwiceAreaBigInt(ring)
  return area < 0n ? -area : area
}

function turn(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x))
}

function same(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function safe(point: PointMm): boolean {
  return Number.isSafeInteger(point?.x) && Number.isSafeInteger(point?.y)
}

// 先检查折返及自交，再去共线点，避免简化掩盖原始拓扑错误。
function corners(points: Points, closed: boolean): PointMm[] {
  const n = points.length
  return points.filter((p, i) => (!closed && (i === 0 || i === n - 1))
    || turn(points[(i + n - 1) % n], p, points[(i + 1) % n]) !== 0n)
}

function simpleRing(points: Points): PointMm[] | undefined {
  if (!points.every(safe)) return
  const ring = cleanPointsMm(points, true)
  if (!isSimpleRingMm(ring, 0)) return
  const result = corners(ring, true)
  return signedTwiceAreaBigInt(result) > 0n ? result : result.reverse()
}

// 沿线段的参数始终为分母正的有理数。分数比较、区间采样和点定位均不经过浮点除法。
interface Ratio { n: bigint; d: bigint }
interface ExactPoint { x: bigint; y: bigint; d: bigint }
const start = { n: 0n, d: 1n }, end = { n: 1n, d: 1n }

function ratio(n: bigint, d: bigint): Ratio {
  return d < 0n ? { n: -n, d: -d } : { n, d }
}

function compare(a: Ratio, b: Ratio): number {
  const diff = a.n * b.d - b.n * a.d
  return diff < 0n ? -1 : diff > 0n ? 1 : 0
}

function between(a: Ratio, b: Ratio): Ratio {
  // 正分母的中项分数严格落在两个不同端点之间。
  return { n: a.n + b.n, d: a.d + b.d }
}

function at(a: PointMm, b: PointMm, { n, d }: Ratio): ExactPoint {
  return {
    x: BigInt(a.x) * (d - n) + BigInt(b.x) * n,
    y: BigInt(a.y) * (d - n) + BigInt(b.y) * n,
    d,
  }
}

function locate({ x, y, d }: ExactPoint, ring: Points): 'inside' | 'outside' | 'boundary' {
  let inside = false
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    const ay = BigInt(a.y) * d - y, by = BigInt(b.y) * d - y
    if ((ay > 0n && by > 0n) || (ay < 0n && by < 0n)) continue
    const ax = BigInt(a.x) * d - x, bx = BigInt(b.x) * d - x
    const cross = ax * by - bx * ay
    if (cross === 0n && ax * bx <= 0n) return 'boundary'
    if ((ay > 0n) !== (by > 0n) && (cross > 0n) === (by > ay)) inside = !inside
  }
  return inside ? 'inside' : 'outside'
}

function exact(p: PointMm): ExactPoint {
  return { x: BigInt(p.x), y: BigInt(p.y), d: 1n }
}

/** 返回 ab 与 cd 相交处在 ab 上的参数，正长共线区间保留两端。 */
function contact(a: PointMm, b: PointMm, c: PointMm, d: PointMm): { t: Ratio; until?: Ratio } | undefined {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
    || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return
  const ca = turn(c, d, a), cb = turn(c, d, b)
  if (ca * cb > 0n) return
  if (ca !== cb) {
    if (turn(a, b, c) * turn(a, b, d) > 0n) return
    return { t: ratio(ca, ca - cb) }
  }
  const axis = a.x !== b.x ? 'x' : 'y'
  const delta = BigInt(b[axis]) - BigInt(a[axis])
  let lo = ratio(BigInt(c[axis]) - BigInt(a[axis]), delta)
  let hi = ratio(BigInt(d[axis]) - BigInt(a[axis]), delta)
  if (compare(lo, hi) > 0) [lo, hi] = [hi, lo]
  if (lo.n < 0n) lo = start
  if (hi.n > hi.d) hi = end
  return compare(lo, hi) < 0 ? { t: lo, until: hi } : { t: lo }
}

function roundRatio(n: bigint, d: bigint): bigint {
  const rem = ((n % d) + d) % d
  return (n - rem) / d + (2n * rem >= d ? 1n : 0n)
}

function snap(p: ExactPoint, a: PointMm, b: PointMm): PointMm {
  const x = roundRatio(p.x, p.d)
  // 负 45° 边的两个半毫米不能同时向上舍入。
  const y = BigInt(b.x) - BigInt(a.x) === BigInt(a.y) - BigInt(b.y)
    ? BigInt(a.y) - (x - BigInt(a.x)) : roundRatio(p.y, p.d)
  const point = { x: Number(x), y: Number(y) }
  return same(point, a) ? a : same(point, b) ? b : point
}

interface Crossing { segment: number; edge: number; t: Ratio }

function crossings(ring: Points, line: Points): Crossing[] | Rejection<SplitRejectCode> {
  const hits: Crossing[] = []
  for (let segment = 0; segment < line.length - 1; segment++) {
    const local: Crossing[] = []
    for (let edge = 0; edge < ring.length; edge++) {
      const hit = contact(line[segment], line[segment + 1], ring[edge], ring[(edge + 1) % ring.length])
      if (!hit) continue
      if (hit.until) return reject('boundary-overlap', '切口与外边界有重合线段，请避开贴边绘制。')
      // 切口顶点归后一段，外环顶点由同一段上的精确参数去重。
      if (hit.t.n !== hit.t.d || segment === line.length - 2) local.push({ segment, edge, t: hit.t })
    }
    local.sort((a, b) => compare(a.t, b.t))
    for (let i = 0; i < local.length; i++) {
      if (!i || compare(local[i - 1].t, local[i].t)) hits.push(local[i])
    }
  }
  if (hits.length !== 2) return reject('crossing-count', '切口须恰好横穿外边界两次，不能擦边或多次进出。')
  const [first, last] = hits
  // 两个孤立接触把简单折线分成三个无边界接触的连通段。只需分别验证外、内、外。
  const sample = between(first.t, first.segment === last.segment ? last.t : end)
  if (locate(exact(line[0]), ring) !== 'outside' || locate(exact(line[line.length - 1]), ring) !== 'outside'
    || locate(at(line[first.segment], line[first.segment + 1], sample), ring) !== 'inside') {
    return reject('not-through', '请从区外起笔，穿过内部后在区外收笔，避免切线擦边。')
  }
  return hits
}

function insertOnEdges(ring: Points, additions: Map<number, PointMm[]>): PointMm[] {
  const result: PointMm[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    result.push(a)
    const extra = additions.get(i)
    if (!extra) continue
    const axis = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'x' : 'y'
    const sign = b[axis] > a[axis] ? 1 : -1
    extra.sort((p, q) => sign * (p[axis] - q[axis]))
    for (const p of extra) if (!same(result[result.length - 1], p) && !same(p, b)) result.push(p)
  }
  return result
}

function addVertex(additions: Map<number, PointMm[]>, edge: number, point: PointMm) {
  const points = additions.get(edge)
  if (points) points.push(point)
  else additions.set(edge, [point])
}

// 用包围盒中心最小化局部坐标绝对值。以某个首点为原点时，布尔库的相对
// 容差可能吞掉另一端的 1 mm 邻区，且结果会依赖两个输入的顺序。
function clipFrame(...rings: Points[]) {
  function coordinates(axis: 'x' | 'y') {
    let low = rings[0][0][axis], high = low
    for (const ring of rings) for (const p of ring) {
      low = Math.min(low, p[axis])
      high = Math.max(high, p[axis])
    }
    // 横跨正负安全整数极限时，平移仍可能丢失 1 mm。纯正交边在各轴
    // 独立严格单调映射下仍是线段，交点的两坐标也必定来自输入。
    if (!Number.isSafeInteger(high - low) && rings.every(ring => ring.every((a, i) => {
      const b = ring[(i + 1) % ring.length]
      return a.x === b.x || a.y === b.y
    }))) {
      const values = [...new Set(rings.flatMap(ring => ring.map(p => p[axis])))].sort((a, b) => a - b)
      const indices = new Map(values.map((value, i) => [value, i]))
      return { encode: (v: number) => indices.get(v)!, decode: (v: number) => values[v] }
    }
    const offset = Number((BigInt(low) + BigInt(high)) / 2n)
    return { encode: (v: number) => v - offset, decode: (v: number) => v + offset }
  }
  const xs = coordinates('x'), ys = coordinates('y')
  function polygon(ring: Points): Polygon {
    return [ring.map(p => [xs.encode(p.x), ys.encode(p.y)])]
  }
  function outer(poly: Polygon): PointMm[] | undefined {
    if (poly.length !== 1 || !poly[0].every(([x, y]) => Number.isSafeInteger(x) && Number.isSafeInteger(y))) return
    return simpleRing(poly[0].map(([x, y]) => ({ x: xs.decode(x), y: ys.decode(y) })))
  }
  return { polygon, outer }
}

/** 沿外环正向取两端之间的开链。 */
function chain(ring: Points, from: number, to: number): PointMm[] {
  return from < to ? ring.slice(from + 1, to) : [...ring.slice(from + 1), ...ring.slice(0, to)]
}

export function splitPolygonByOpenCurveMm(polygonMm: Points, cutCurveMm: Points, options: SplitOptions = {}): SplitResult {
  const min = minTwiceArea(options)
  if (min === undefined) return reject('invalid-min-area', '最小面积须为非负整数平方毫米。')
  const ring = simpleRing(polygonMm)
  if (!ring) return reject('invalid-polygon', '原区须为安全整数毫米的简单无孔多边形。')
  const cleaned = cutCurveMm.every(safe) ? cleanPointsMm(cutCurveMm, false) : []
  if (!isSimplePolylineMm(cleaned)) return reject('invalid-curve', '切口须为至少两点的整数毫米开放折线，不能自交、闭合或折返。')
  const line = corners(cleaned, false)
  const hits = crossings(ring, line)
  if (!Array.isArray(hits)) return hits
  const [first, last] = hits
  const additions = new Map<number, PointMm[]>()
  let moved = false
  const [p, q] = hits.map(({ segment, edge, t }) => {
    const a = ring[edge], b = ring[(edge + 1) % ring.length]
    const point = snap(at(line[segment], line[segment + 1], t), a, b)
    if (turn(a, b, point) !== 0n) moved = true
    addVertex(additions, edge, point)
    return point
  })
  if (moved && options.strictCoverage !== false) {
    return reject('off-boundary', '交点取整偏离原斜边，请调整切口落点到边上的整毫米点或网格。')
  }
  // 交点恰好是收刀段起点时不再复制该顶点，两个子区和 intersections 共用同一对端点。
  const stop = last.t.n === 0n ? last.segment : last.segment + 1
  const inner = [p, ...line.slice(first.segment + 1, stop), q]
  if (!safe(p) || !safe(q) || same(p, q) || !isSimplePolylineMm(inner)) {
    return reject('collapsed-seam', '取整后切缝重合、折返或自交，请拉开交点。')
  }
  const seam = corners(inner, false)
  const boundary = insertOnEdges(ring, additions)
  if (moved && !isSimpleRingMm(boundary, 0)) return reject('invalid-result', '取整后外环自交或退化。')
  const i = boundary.findIndex(v => same(v, p)), j = boundary.findIndex(v => same(v, q))
  // 两片都沿正向外环行走，共享端点即使与相邻边共线也不能删。
  const pieceA = [...seam, ...chain(boundary, j, i)]
  const pieceB = [...seam.slice().reverse(), ...chain(boundary, i, j)]
  const areaA = signedTwiceAreaBigInt(pieceA), areaB = signedTwiceAreaBigInt(pieceB)
  if (areaA <= 0n || areaB <= 0n || !isSimpleRingMm(pieceA, 0) || !isSimpleRingMm(pieceB, 0)) {
    return reject('invalid-result', '取整后切口触碰外边界、子区自交或退化。')
  }
  if (areaA < min || areaB < min) return reject('piece-too-small', '切分后的子区小于最小面积，请远离边角。')
  const original = moved ? boundary : ring
  if (areaA + areaB !== polygonAreaTwiceBigInt(original)) return reject('coverage-mismatch', '切分后面积不守恒。')
  const { polygon } = clipFrame(original, pieceA, pieceB)
  const a = polygon(pieceA), b = polygon(pieceB)
  try {
    if (polygonClipping.intersection(a, b).length
      || polygonClipping.xor(polygonClipping.union(a, b), polygon(original)).length) {
      return reject('coverage-mismatch', '切分后子区重叠或未完整覆盖原区。')
    }
  } catch {
    return reject('clipping-failed', '无法验证切分后的边界覆盖，请调整切口。')
  }
  return { ok: true, pieceA, pieceB, sharedSeamMm: seam, intersections: [p, q] }
}

function shareEdge(a: Points, b: Points): boolean {
  return a.some((p, i) => b.some((q, j) =>
    contact(p, a[(i + 1) % a.length], q, b[(j + 1) % b.length])?.until !== undefined))
}

export function mergeAdjacentPolygonsMm(polyA: Points, polyB: Points, options: DistrictGeometryOptions = {}): MergeResult {
  const min = minTwiceArea(options)
  if (min === undefined) return reject('invalid-min-area', '最小面积须为非负整数平方毫米。')
  const a = simpleRing(polyA), b = simpleRing(polyB)
  if (!a || !b) return reject('invalid-polygon', '两个待合并区域都须为整数毫米简单无孔多边形。')
  const { polygon, outer } = clipFrame(a, b)
  const left = polygon(a), right = polygon(b)
  try {
    if (polygonClipping.intersection(left, right).length) return reject('overlap', '待合并区域内部重叠。')
    if (!shareEdge(a, b)) return reject('no-shared-edge', '两区须共享一段正长度的边，点接触或缝隙不能合并。')
    const union = polygonClipping.union(left, right)
    if (union.length !== 1) return reject('disconnected', '合并后区域不连通。')
    if (union[0].length > 1) return reject('hole', '合并会形成孔洞。')
    const merged = outer(union[0])
    if (!merged) return reject('invalid-result', '合并后的外环不是合法的整数毫米简单多边形。')
    const area = polygonAreaTwiceBigInt(merged)
    if (area < min) return reject('piece-too-small', '合并后的区域小于最小面积。')
    if (area !== polygonAreaTwiceBigInt(a) + polygonAreaTwiceBigInt(b)) {
      return reject('coverage-mismatch', '合并后面积不守恒。')
    }
    return { ok: true, polygonMm: merged }
  } catch {
    return reject('clipping-failed', '无法验证合并边界，请检查公共边。')
  }
}

// 先把套索与源区真正横穿的交点同时插入两个环。这样即使布尔库对斜边求交
// 有浮点误差，也不会误拒整数交点或把非整数交点静默舍入。
function nodeTransferEdges(source: Points, lasso: Points): [PointMm[], PointMm[]] | undefined {
  const sourceNodes = new Map<number, PointMm[]>(), lassoNodes = new Map<number, PointMm[]>()
  for (let i = 0; i < source.length; i++) {
    const a = source[i], b = source[(i + 1) % source.length]
    for (let j = 0; j < lasso.length; j++) {
      const hit = contact(a, b, lasso[j], lasso[(j + 1) % lasso.length])
      if (!hit || hit.until || !hit.t.n || hit.t.n === hit.t.d) continue
      const { x, y, d } = at(a, b, hit.t)
      if (x % d || y % d) return
      const p = { x: Number(x / d), y: Number(y / d) }
      addVertex(sourceNodes, i, p)
      addVertex(lassoNodes, j, p)
    }
  }
  return [insertOnEdges(source, sourceNodes), insertOnEdges(lasso, lassoNodes)]
}

export function transferPolygonRegionMm(
  sourceA: Points, targetB: Points, lassoS: Points, options: DistrictGeometryOptions = {},
): TransferResult {
  const min = minTwiceArea(options)
  if (min === undefined) return reject('invalid-min-area', '最小面积须为非负整数平方毫米。')
  const source = simpleRing(sourceA), target = simpleRing(targetB), lasso = simpleRing(lassoS)
  if (!source) return reject('invalid-source', '源区须为整数毫米简单无孔多边形。')
  if (!target) return reject('invalid-target', '目标区须为整数毫米简单无孔多边形。')
  if (!lasso) return reject('invalid-lasso', '套索须为整数毫米简单无孔多边形。')
  const { polygon, outer } = clipFrame(source, target, lasso)
  const a = polygon(source), b = polygon(target)
  try {
    if (polygonClipping.intersection(a, b).length) return reject('overlap', '源区和目标区内部重叠。')
    const noded = nodeTransferEdges(source, lasso)
    if (!noded) return reject('non-integer-intersection', '套索与源区的交点不在整毫米位置，无法无损划转。')
    const t: MultiPolygon = polygonClipping.intersection(polygon(noded[0]), polygon(noded[1]))
    if (!t.length) return reject('empty-transfer', '套索没有覆盖源区内部。')
    const transferredMm: PointMm[][] = []
    let movedArea = 0n
    for (const poly of t) {
      const part = outer(poly)
      if (!part) return reject('invalid-result', '划转部分的轮廓不合法。')
      const partArea = polygonAreaTwiceBigInt(part)
      if (partArea < min) return reject('piece-too-small', '套索选中的源区包含小于最小面积的碎片。')
      movedArea += partArea
      transferredMm.push(part)
    }

    const remaining = polygonClipping.difference(a, t)
    if (!remaining.length) return reject('empty-source', '划转后源区将为空。')
    if (remaining.length !== 1) return reject('source-disconnected', '划转会把源区分成多块。')
    if (remaining[0].length !== 1) return reject('source-hole', '划转会在源区内部形成孔洞。')
    const extended = polygonClipping.union(b, t)
    if (extended.length !== 1) return reject('target-disconnected', '划转部分与目标区不连通，不能跨越缝隙。')
    if (extended[0].length !== 1) return reject('target-hole', '划转会使目标区形成孔洞。')
    const sourceMm = outer(remaining[0]), targetMm = outer(extended[0])
    if (!sourceMm || !targetMm) return reject('invalid-result', '划转后须得到两个整数毫米简单多边形。')
    const left = polygonAreaTwiceBigInt(sourceMm), right = polygonAreaTwiceBigInt(targetMm)
    if (left < min || right < min) return reject('piece-too-small', '划转后的区域小于最小面积。')
    if (left + movedArea !== polygonAreaTwiceBigInt(source) || right !== polygonAreaTwiceBigInt(target) + movedArea
      || polygonClipping.intersection(remaining, extended).length
      || polygonClipping.xor(polygonClipping.union(a, b), polygonClipping.union(remaining, extended)).length) {
      return reject('coverage-mismatch', '划转后面积不守恒、区域重叠或覆盖范围改变。')
    }
    return { ok: true, sourceMm, targetMm, transferredMm }
  } catch {
    return reject('clipping-failed', '无法验证划转后的边界，请调整套索。')
  }
}

export interface SeamItem {
  anchorMm: PointMm
  footprintMm?: Points
}

export interface SeamAssignment<T> {
  item: T
  side: 'A' | 'B' | 'outside'
  onBoundary: boolean
  seamHeld: boolean
}

// 切缝只要有一段严格穿过占地内部，就有两侧占地；相切或沿边行走均不算。
// 按交点分段还能识别所有占地顶点落在同侧、切缝却从中间绕入的情形。
function crossesFootprint(seam: Points, ring: Points): boolean {
  for (let i = 1; i < seam.length; i++) {
    const a = seam[i - 1], b = seam[i]
    if (same(a, b)) continue
    const breaks = [start, end]
    for (let j = 0; j < ring.length; j++) {
      const hit = contact(a, b, ring[j], ring[(j + 1) % ring.length])
      if (hit) breaks.push(hit.t)
      if (hit?.until) breaks.push(hit.until)
    }
    breaks.sort(compare)
    for (let j = 1; j < breaks.length; j++) {
      const lo = breaks[j - 1], hi = breaks[j]
      if (compare(lo, hi) < 0 && locate(at(a, b, between(lo, hi)), ring) === 'inside') return true
    }
  }
  return false
}

/** 按输入顺序保留成员引用。锚点正好落在共享边时归 A，区外成员单列，绝不移动或重算。 */
export function partitionPointsAcrossSeamMm<T extends SeamItem>(
  pieceA: Points, pieceB: Points, sharedSeamMm: Points, items: readonly T[],
): SeamAssignment<T>[] {
  return items.map(item => {
    const point = exact(item.anchorMm)
    const a = locate(point, pieceA), b = locate(point, pieceB)
    const footprint = item.footprintMm
    return {
      item,
      side: a !== 'outside' ? 'A' : b !== 'outside' ? 'B' : 'outside',
      onBoundary: a === 'boundary' || b === 'boundary',
      seamHeld: !!footprint && footprint.length >= 3 && crossesFootprint(sharedSeamMm, footprint),
    }
  })
}
