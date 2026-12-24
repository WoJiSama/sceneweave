import polygonClipping, { type Polygon } from 'polygon-clipping'
import { describe, expect, it } from 'vitest'
import {
  MIN_DISTRICT_PIECE_AREA_MM2, mergeAdjacentPolygonsMm, partitionPointsAcrossSeamMm,
  polygonAreaTwiceBigInt, signedTwiceAreaBigInt, splitPolygonByOpenCurveMm, transferPolygonRegionMm,
  type SplitResult,
} from './district-geometry.js'
import { isSimplePolylineMm, isSimpleRingMm } from './drawing.js'
import type { PointMm } from './world.js'

type Ring = PointMm[]
type Split = Extract<SplitResult, { ok: true }>
const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, right: number, bottom: number): Ring =>
  [p(x, y), p(right, y), p(right, bottom), p(x, bottom)]
const square = rect(0, 0, 6000, 6000)
const uShape = [p(0, 0), p(6000, 0), p(6000, 6000), p(4000, 6000),
  p(4000, 2000), p(2000, 2000), p(2000, 6000), p(0, 6000)]

function random(seed: number) {
  let state = seed >>> 0
  return (limit: number) => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % limit
  }
}

function transform(index: number, dx: number, dy: number) {
  return (points: Ring) => points.map(({ x, y }) => {
    if (index & 1) [x, y] = [y, x]
    return p(dx + (index & 2 ? -x : x), dy + (index & 4 ? -y : y))
  })
}

function success<T extends { ok: true } | { ok: false; code: string; reason: string }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error(result.code + ' ' + result.reason)
  return result as Extract<T, { ok: true }>
}

function check(condition: boolean, invariant: string) {
  if (!condition) throw new Error(invariant)
}

function cases(count: number, run: (i: number) => void) {
  for (let i = 0; i < count; i++) {
    try {
      run(i)
    } catch (error) {
      throw new Error('样本 ' + i + ' 失败，' + String(error), { cause: error })
    }
  }
}

function cross(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(c.x) - BigInt(a.x)) * (BigInt(b.y) - BigInt(a.y))
}

// 独立用三角扇验证鞋带公式，包含非凸多边形的负贡献。
function area(ring: Ring): bigint {
  let sum = 0n
  for (let i = 2; i < ring.length; i++) sum += cross(ring[0], ring[i - 1], ring[i])
  return sum < 0n ? -sum : sum
}

function polygon(ring: Ring): Polygon {
  return [ring.map(({ x, y }) => [x, y])]
}

function equal(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function valid(ring: Ring, critical: Ring = []) {
  check(ring.every(v => Number.isSafeInteger(v.x) && Number.isSafeInteger(v.y)), '非安全整数毫米')
  check(isSimpleRingMm(ring, 0), '自交、零长边或退化')
  const twice = area(ring)
  check(twice >= 2n * MIN_DISTRICT_PIECE_AREA_MM2 && signedTwiceAreaBigInt(ring) === twice, '面积或绕向错误')
  check(ring.every((v, i) => critical.some(c => equal(c, v))
    || cross(ring[(i + ring.length - 1) % ring.length], v, ring[(i + 1) % ring.length]) !== 0n), '共线冗余点')
}

function includesChain(ring: Ring, chain: Ring): boolean {
  const first = ring.findIndex(v => equal(v, chain[0]))
  return first >= 0 && chain.every((v, i) => equal(ring[(first + i) % ring.length], v))
}

function verifyCut(original: Ring, { pieceA: a, pieceB: b, intersections, sharedSeamMm: seam }: Split) {
  valid(a, intersections)
  valid(b, intersections)
  check(isSimplePolylineMm(seam) && intersections[0] === seam[0]
    && intersections[1] === seam[seam.length - 1], '切缝与两个交点不符')
  check(includesChain(a, seam) && includesChain(b, seam.slice().reverse()), '共享边序列不互逆')
  check(area(a) + area(b) === area(original), '切分面积不守恒')
  check(polygonClipping.intersection(polygon(a), polygon(b)).length === 0, '子区内部重叠')
  const union = polygonClipping.union(polygon(a), polygon(b))
  check(polygonClipping.xor(union, polygon(original)).length === 0, '切分对称差非空')
}

function restored(original: Ring, result: Ring) {
  valid(result)
  check(area(result) === area(original), '还原面积错误')
  check(polygonClipping.xor(polygon(original), polygon(result)).length === 0, '还原轮廓错误')
}

function splitSample(index: number): [Ring, Ring] {
  const rand = random(0x51ee5a17 + index)
  const w = 4 * (3000 + rand(5000)), h = 4 * (2500 + rand(3000))
  const x = w / 4 + rand(w / 2), y = h / 4 + rand(h / 2)
  let ring = rect(0, 0, w, h), cut: Ring
  switch (index % 10) {
    case 0: // 直线与两条边的交点通常都不是原始采样点
      cut = [p(-rand(1000) - 1, y), p(w + 1001, h - y)]
      break
    case 1: // 单调波浪线
      cut = [p(x, -1000)]
      for (let k = 1; k < 12; k++) cut.push(p(w / 4 + rand(w / 2), Math.floor(h * k / 12)))
      cut.push(p(w - x, h + 1000))
      break
    case 2: // 过两个原顶点，切口顶点与外环顶点重合
      cut = [p(-900, -800), p(0, 0), p(x, y), p(w, h), p(w + 900, h + 800)]
      break
    case 3: { // 非 45° 平行四边形，每条斜边有精确整毫米交点
      const dx = 4 * (300 + rand(1000))
      ring = [p(0, 0), p(w, 0), p(w + dx, h), p(dx, h)]
      cut = [p(-1000, h / 4), p(w / 2, h / 4), p(3 * w / 4, 3 * h / 4), p(w + dx + 1, 3 * h / 4)]
      break
    }
    case 4: { // 45° 边的半毫米平局
      const k = w / 2
      ring = [p(0, k), p(k, 0), p(2 * k, k), p(k, 2 * k)]
      cut = [p(0, 1), p(2 * k, 2 * k + 1)]
      break
    }
    case 5: // 凹区，出点落在凹口
      ring = [p(0, 0), p(w, 0), p(w, h), p(3 * w / 4, h), p(3 * w / 4, h / 2),
        p(w / 4, h / 2), p(w / 4, h), p(0, h)]
      cut = [p(x, -1000), p(w / 2, h / 4), p(x, h + 1000)]
      break
    case 6: // 同一条外边上进出，闭合时有一条空的外环开链
      cut = [p(w / 4, -1), p(w / 4, y), p(x, 3 * h / 4), p(3 * w / 4, y), p(3 * w / 4, -1)]
      break
    case 7: // 凸六边形，穿过左右顶点
      ring = [p(0, y), p(w / 4, 0), p(3 * w / 4, 0), p(w, y), p(3 * w / 4, h), p(w / 4, h)]
      cut = [p(-2000, y), p(w + 2000, y)]
      break
    case 8: // 折线恰在边界转弯
      cut = [p(-500, y - 300), p(0, y), p(x, h - y), p(w, y), p(w + 1000, y - 900)]
      break
    default: // 凹顶点横穿
      ring = [p(0, 0), p(w, 0), p(w, y), p(x, y), p(x, h), p(0, h)]
      cut = [p(-x, -y), p(2 * x, 2 * y)]
  }
  const map = transform(Math.floor(index / 10), rand(2000000) - 1000000, rand(2000000) - 1000000)
  return [map(rand(2) ? ring : ring.reverse()), map(rand(2) ? cut : cut.reverse())]
}

describe('开放曲线无损切分和相邻合并', () => {
  it('1,000 组切分逐一验共享边、面积、交集、并集，再做 1,000 组合并往返', () => {
    cases(1000, i => {
      const [ring, cut] = splitSample(i)
      const result = success(splitPolygonByOpenCurveMm(ring, cut))
      verifyCut(ring, result)
      restored(ring, success(mergeAdjacentPolygonsMm(result.pieceA, result.pieceB)).polygonMm)
    })
  })
})

function verifyTransfer(a: Ring, b: Ring, lasso: Ring) {
  const result = success(transferPolygonRegionMm(a, b, lasso))
  const { sourceMm, targetMm, transferredMm } = result
  valid(sourceMm)
  valid(targetMm)
  for (const part of transferredMm) valid(part)
  check(area(sourceMm) + area(targetMm) === area(a) + area(b), '划转总面积不守恒')
  const newA = polygon(sourceMm), newB = polygon(targetMm)
  const t = polygonClipping.intersection(polygon(a), polygon(lasso))
  check(!polygonClipping.xor(t, transferredMm.map(polygon)).length, 'T 与套索选中的源区不符')
  check(!polygonClipping.xor(polygonClipping.difference(polygon(a), t), newA).length, '源区差集不符')
  check(!polygonClipping.xor(polygonClipping.union(polygon(b), t), newB).length, '目标区并集不符')
  check(!polygonClipping.intersection(newA, newB).length, '划转后重叠')
  return result
}

it('500 组套索划转再划回，跨出原区或覆盖目标区的套索只转移源区交集', () => {
  cases(500, i => {
    const rand = random(0x62bcffff - i)
    const w = 10000 + rand(10000), h = 4 * (2000 + rand(2000)), depth = 600 + rand(3000)
    const map = transform(i, rand(100000) - 50000, rand(100000) - 50000)
    const a = map(rect(0, 0, w, h)), b = map(rect(w, 0, w + 8000, h))
    const lo = i % 3 ? h / 4 : -1500, hi = i % 2 ? 3 * h / 4 : h + 500
    const lasso = map([p(w - depth, lo), p(w + 9000, lo), p(w + 9000, hi), p(w - depth, hi),
      p(w - depth, 3 * h / 4 - 100), p(w - 2 * depth, h / 2), p(w - depth, h / 4 + 100)])
    const forward = verifyTransfer(a, b, lasso)
    check(forward.transferredMm.length === 1, '意外的交集分片')
    const back = verifyTransfer(forward.targetMm, forward.sourceMm, forward.transferredMm[0])
    restored(a, back.targetMm)
    restored(b, back.sourceMm)
  })
})

// 每刀继续切上次剩下的区域。分离片压栈，逆序合回，每一步核算所有片的面积。
function sequence(seed: number, steps: number, dense: boolean) {
  const rand = random(seed)
  const h = 4000 + rand(4000), width = (steps + 1) * 5000
  const map = transform(seed, rand(300000) - 150000, rand(300000) - 150000)
  const original = map(rect(0, 0, width, h))
  const total = area(original)
  const stack: Ring[] = []
  let current = original, detached = 0n
  for (let i = 1; i <= steps; i++) {
    const x = 5000 * i - 1500 + rand(3000)
    const bends = dense ? 10 : rand(5)
    const cut = [p(x, -100)]
    for (let k = 1; k <= bends; k++) cut.push(p(x + rand(1201) - 600, Math.floor(h * k / (bends + 1))))
    cut.push(p(x, h + 100))
    const split = success(splitPolygonByOpenCurveMm(current, map(rand(2) ? cut : cut.reverse())))
    verifyCut(current, split)
    const keepA = split.pieceA.some(v => equal(v, original[1]))
    const other = keepA ? split.pieceB : split.pieceA
    stack.push(other)
    detached += area(other)
    current = keepA ? split.pieceA : split.pieceB
    check(detached + area(current) === total, '连续切分面积漂移，步 ' + i)
  }
  while (stack.length) {
    const other = stack.pop()!
    current = success(mergeAdjacentPolygonsMm(other, current)).polygonMm
    detached -= area(other)
    check(detached + area(current) === total, '逆序合并面积漂移，余 ' + stack.length)
  }
  restored(original, current)
}

describe('连续剪拼零累计误差', () => {
  for (let batch = 0; batch < 4; batch++) {
    it('25 组 × 100 刀随机连切及逆序合并，第 ' + (batch + 1) + ' 组种子', () => {
      cases(25, i => sequence(0x22bc3547 + batch * 25 + i, 100, false))
    })
  }
  it('另做 100 刀连续十折点曲线切分和逆序合并，逐刀复核覆盖', () => {
    sequence(0xc45e7138, 100, true)
  })
})

describe('整数格点与共享端点', () => {
  it('接近正负安全上限仍能区分 1 mm，面积乘积先转 BigInt，含奇数两倍面积', () => {
    const max = Number.MAX_SAFE_INTEGER
    const triangle = [p(-max, -max), p(max, -max), p(max, max)]
    const expected = (2n * BigInt(max)) ** 2n
    expect(signedTwiceAreaBigInt(triangle)).toBe(expected)
    expect(signedTwiceAreaBigInt(triangle.reverse())).toBe(-expected)
    expect(polygonAreaTwiceBigInt(triangle)).toBe(expected)
    const map = transform(0, max - 10000, -max + 1000)
    expect(signedTwiceAreaBigInt(map([p(0, 0), p(1, 0), p(0, 1)]))).toBe(1n)
    const ring = map(square)
    const result = success(splitPolygonByOpenCurveMm(ring, map([p(1, -500), p(1, 6500)]), { minPieceAreaMm2: 6000n }))
    expect(area(result.pieceA)).toBe(12000n)
    expect(area(result.pieceA) + area(result.pieceB)).toBe(area(ring))
    expect(result.sharedSeamMm).toEqual(map([p(1, 0), p(1, 6000)]))
    const merged = success(mergeAdjacentPolygonsMm(result.pieceA, result.pieceB))
    expect(includesChain(merged.polygonMm, ring)).toBe(true)
    const moved = success(transferPolygonRegionMm(ring, map(rect(6000, 0, 9000, 6000)), map(rect(4500, 0, 6100, 6500))))
    expect(area(moved.sourceMm)).toBe(54_000_000n)
  })

  it('超宽区域末端的 1 mm 邻区不能被布尔运算吞掉，交换输入仍守恒', () => {
    const w = Number.MAX_SAFE_INTEGER, h = 100000
    for (const x of [0, -w]) {
      const left = rect(x, 0, w - 1, h), last = rect(w - 1, 0, w, h)
      for (const [a, b] of [[left, last], [last, left]]) {
        const merged = success(mergeAdjacentPolygonsMm(a, b))
        expect(area(merged.polygonMm)).toBe(2n * (BigInt(w) - BigInt(x)) * BigInt(h))
        expect(includesChain(merged.polygonMm, rect(x, 0, w, h))).toBe(true)
      }
      const transfer = success(transferPolygonRegionMm(left, last, rect(w - 2, 0, w, h)))
      expect(area(transfer.targetMm)).toBe(4n * BigInt(h))
      const split = success(splitPolygonByOpenCurveMm(rect(x, 0, w, h), [p(w - 1, -1), p(w - 1, h + 1)]))
      expect(area(split.pieceB)).toBe(2n * BigInt(h))
    }
  })

  it('在凹顶点转弯时，两段共线的外边和切缝之间仍保留拓扑端点', () => {
    const cut = [p(3000, 3000), p(2000, 2000), p(-500, 2000)]
    const result = success(splitPolygonByOpenCurveMm(uShape, cut))
    verifyCut(uShape, result)
    expect(result.intersections).toEqual([p(2000, 2000), p(0, 2000)])
    restored(uShape, success(mergeAdjacentPolygonsMm(result.pieceA, result.pieceB)).polygonMm)
  })

  it('允许清理相邻重复点、闭合点和共线细分，不改变输入或切缝方向', () => {
    const ring = [...square, square[3], p(0, 2500), square[0]]
    const cut = [p(-10, 3000), p(-10, 3000), p(500, 3000), p(4000, 3000), p(7000, 3000)]
    const result = success(splitPolygonByOpenCurveMm(Object.freeze(ring), Object.freeze(cut)))
    verifyCut(ring, result)
    expect(result.sharedSeamMm).toEqual([p(0, 3000), p(6000, 3000)])
    expect(result.pieceA).toHaveLength(4)
    expect(result.pieceB).toHaveLength(4)
  })

  it('默认面积恰好 0.1 平方米时通过，可精确提高阈值', () => {
    const ring = rect(0, 0, 2000, 1000), cut = [p(100, -1), p(100, 1001)]
    verifyCut(ring, success(splitPolygonByOpenCurveMm(ring, cut)))
    expect(splitPolygonByOpenCurveMm(ring, cut, { minPieceAreaMm2: 100001n })).toMatchObject({ code: 'piece-too-small' })
  })

  it('两侧斜边取整偏差即使抵消也不能默认放行，显式放宽时以修订外环为准', () => {
    const ring = [p(0, 0), p(6000, 0), p(7000, 3000), p(1000, 3000)]
    const cut = [p(-500, 1000), p(7500, 1000)]
    expect(splitPolygonByOpenCurveMm(ring, cut)).toMatchObject({ code: 'off-boundary' })
    const result = success(splitPolygonByOpenCurveMm(ring, cut, { strictCoverage: false }))
    expect(area(result.pieceA) + area(result.pieceB)).toBe(area(ring))
    expect(polygonClipping.xor(polygonClipping.union(polygon(result.pieceA), polygon(result.pieceB)), polygon(ring))).not.toEqual([])
    verifyCut([ring[0], ring[1], p(6333, 1000), ring[2], ring[3], p(333, 1000)], result)
  })

  it('允许仅部分共边的合并，允许精确穿过斜边的套索', () => {
    const right = rect(6000, 1000, 8000, 4000)
    const merged = success(mergeAdjacentPolygonsMm(square, right))
    valid(merged.polygonMm)
    expect(area(merged.polygonMm)).toBe(area(square) + area(right))
    const lasso = [p(4000, 2000), p(7000, 500), p(7000, 4500), p(4000, 3000)]
    verifyTransfer(square, right, lasso)
  })

  it('套索交集分为两块时仍可完整过户，单块碎片不能用总面积掩盖', () => {
    const lasso = (top: number) => [p(4000, top), p(7000, top), p(7000, 5500), p(4000, 5500),
      p(4000, 4500), p(6500, 4500), p(6500, 1500), p(4000, 1500)]
    const moved = verifyTransfer(square, right, lasso(500))
    expect(moved.transferredMm).toHaveLength(2)
    expect(transferPolygonRegionMm(square, right, lasso(1499))).toMatchObject({ code: 'piece-too-small' })
    let a = moved.sourceMm, b = moved.targetMm
    for (const part of moved.transferredMm) {
      const back = verifyTransfer(b, a, part)
      a = back.targetMm
      b = back.sourceMm
    }
    restored(square, a)
    restored(right, b)
  })

  it('量化后切缝若贴住凹口边即拒绝，不能只检查取整前的内部链', () => {
    const cut = [p(-6000, 1999), p(5000, 2000), p(7000, 1200)]
    expect(splitPolygonByOpenCurveMm(uShape, cut)).toMatchObject({ ok: false, code: 'invalid-result' })
  })
})

describe('成员锚点与跨缝持有', () => {
  it('只标记切缝穿过内部的占地，贴边、点切、缝上锚点和区外成员可区分', () => {
    const { pieceA, pieceB, sharedSeamMm } = success(splitPolygonByOpenCurveMm(square, [p(3000, -1), p(3000, 6001)]))
    const items = [
      { anchorMm: p(2000, 1000) },
      { anchorMm: p(4000, 1000) },
      { anchorMm: p(2900, 3000), footprintMm: rect(2700, 2600, 3400, 3500) },
      { anchorMm: p(3300, 3000), footprintMm: rect(3000, 2600, 3400, 3500) },
      { anchorMm: p(3300, 3000), footprintMm: [p(3000, 3000), p(3700, 2500), p(3700, 3500)] },
      { anchorMm: p(3000, 3000) },
      { anchorMm: p(6000, 2000) },
      { anchorMm: p(6200, 2000) },
      { anchorMm: p(3100, 500), footprintMm: rect(2999, 500, 3500, 501) },
    ]
    const snapshot = JSON.stringify(items)
    const assignments = partitionPointsAcrossSeamMm(pieceA, pieceB, sharedSeamMm, items)
    expect(assignments.map(v => [v.side, v.onBoundary, v.seamHeld])).toEqual([
      ['A', false, false], ['B', false, false], ['A', false, true], ['B', false, false],
      ['B', false, false], ['A', true, false], ['B', true, false], ['outside', false, false], ['B', false, true],
    ])
    const subdivided = [sharedSeamMm[0], p(3000, 500), p(3000, 3000), sharedSeamMm[1]]
    expect(partitionPointsAcrossSeamMm(pieceA, pieceB, subdivided, items)).toEqual(assignments)
    expect(assignments.every((value, i) => value.item === items[i])).toBe(true)
    expect(JSON.stringify(items)).toBe(snapshot)
  })

  it('切缝拐入占地时，即使四角都在同一侧也保持成员不动', () => {
    const map = transform(0, Number.MAX_SAFE_INTEGER - 7000, -Number.MAX_SAFE_INTEGER + 100)
    const cut = map([p(1000, -1), p(1000, 2500), p(3500, 3000), p(1000, 3500), p(1000, 6001)])
    const { pieceA, pieceB, sharedSeamMm } = success(splitPolygonByOpenCurveMm(map(square), cut))
    const footprintMm = map(rect(2000, 2000, 4500, 4000))
    const corners = footprintMm.map(anchorMm => ({ anchorMm }))
    expect(partitionPointsAcrossSeamMm(pieceA, pieceB, sharedSeamMm, corners).every(v => v.side === 'B')).toBe(true)
    const item = { anchorMm: map([p(3000, 3000)])[0], footprintMm }
    expect(partitionPointsAcrossSeamMm(pieceA, pieceB, sharedSeamMm, [item])[0]).toEqual({
      item, side: 'A', onBoundary: false, seamHeld: true,
    })
  })
})

type BadInput = [name: string, code: string, run: (map: (ring: Ring) => Ring) => { ok: boolean }]
const right = rect(6000, 0, 12000, 6000)
const bow = [p(0, 0), p(6000, 6000), p(0, 6000), p(6000, 0)]
const through = [p(-1000, 3000), p(7000, 3000)]
const invalid: BadInput[] = [
  ['自交外环', 'invalid-polygon', m => splitPolygonByOpenCurveMm(m(bow), m(through))],
  ['外环折返', 'invalid-polygon', m => splitPolygonByOpenCurveMm(m([...square, p(0, 100), p(0, 200)]), m(through))],
  ['外环共线退化', 'invalid-polygon', m => splitPolygonByOpenCurveMm(m([p(0, 0), p(2, 0), p(3, 0)]), m(through))],
  ['自交切口', 'invalid-curve', m => splitPolygonByOpenCurveMm(m(square), m(bow))],
  ['闭合切口', 'invalid-curve', m => splitPolygonByOpenCurveMm(m(square), m([...square, square[0]]))],
  ['切口重复至单点', 'invalid-curve', m => splitPolygonByOpenCurveMm(m(square), m([p(4, 7), p(4, 7)]))],
  ['切口折返', 'invalid-curve', m => splitPolygonByOpenCurveMm(m(square), m([...through, p(200, 3000)]))],
  ['全在外侧', 'crossing-count', m => splitPolygonByOpenCurveMm(m(square), m([p(-1, 20), p(-1, 5000)]))],
  ['内部悬空', 'crossing-count', m => splitPolygonByOpenCurveMm(m(square), m([p(1000, 1000), p(4000, 5000)]))],
  ['只穿入', 'crossing-count', m => splitPolygonByOpenCurveMm(m(square), m([p(-20, 20), p(3000, 3000)]))],
  ['单点擦角', 'crossing-count', m => splitPolygonByOpenCurveMm(m(square), m([p(-100, 100), p(100, -100)]))],
  ['两次擦角', 'not-through', m => splitPolygonByOpenCurveMm(m(square),
    m([p(-100, 100), p(0, 0), p(3000, -500), p(6000, 0), p(7000, 1000)]))],
  ['中间压回外边', 'crossing-count', m => splitPolygonByOpenCurveMm(m(square),
    m([through[0], p(1000, 3500), p(3000, 0), p(4000, 2300), through[1]]))],
  ['两端在内部而中间在外', 'not-through', m => splitPolygonByOpenCurveMm(m(uShape), m([p(500, 4000), p(5500, 4000)]))],
  ['凹区四穿', 'crossing-count', m => splitPolygonByOpenCurveMm(m(uShape), m(through))],
  ['整条重合', 'boundary-overlap', m => splitPolygonByOpenCurveMm(m(square), m([p(-1000, 0), p(7000, 0)]))],
  ['局部贴边', 'boundary-overlap', m => splitPolygonByOpenCurveMm(m(square),
    m([p(0, -1), p(0, 1000), p(3000, 2000), p(7000, 3000)]))],
  ['子区过小', 'piece-too-small', m => splitPolygonByOpenCurveMm(m(square), m([p(10, -5), p(10, 6100)]))],
  ['交点量化重合', 'collapsed-seam', m => splitPolygonByOpenCurveMm(m(square), m([p(-1, 2), p(2, -3)]))],
  ['斜边量化损失薄三角', 'off-boundary', m => splitPolygonByOpenCurveMm(
    m([p(0, 0), p(6000, 0), p(7000, 3000), p(0, 3000)]), m([p(-5, 1000), p(7500, 1000)]))],
  ['合并自交', 'invalid-polygon', m => mergeAdjacentPolygonsMm(m(bow), m(right))],
  ['合并只有点触', 'no-shared-edge', m => mergeAdjacentPolygonsMm(m(square), m(rect(6000, 6000, 8000, 8000)))],
  ['合并相距 1 mm', 'no-shared-edge', m => mergeAdjacentPolygonsMm(m(square), m(rect(6001, 0, 9000, 6000)))],
  ['合并重叠 1 mm', 'overlap', m => mergeAdjacentPolygonsMm(m(square), m(rect(5999, 0, 9000, 6000)))],
  ['合并封孔', 'hole', m => mergeAdjacentPolygonsMm(m(uShape), m(rect(0, 6000, 6000, 7000)))],
  ['划转原区重叠', 'overlap', m => transferPolygonRegionMm(m(square), m(square), m(right))],
  ['套索自交', 'invalid-lasso', m => transferPolygonRegionMm(m(square), m(right), m(bow))],
  ['套索只触边', 'empty-transfer', m => transferPolygonRegionMm(m(square), m(right), m(right))],
  ['套索掏空源区', 'empty-source', m => transferPolygonRegionMm(m(square), m(right), m(square))],
  ['套索内部挖洞', 'source-hole', m => transferPolygonRegionMm(m(square), m(right), m(rect(1000, 1000, 2000, 2000)))],
  ['源区分裂', 'source-disconnected', m => transferPolygonRegionMm(m(square), m(right), m(rect(0, 1000, 6000, 3000)))],
  ['目标区不连通', 'target-disconnected', m => transferPolygonRegionMm(m(square), m(right), m(rect(0, 0, 1000, 6000)))],
  ['目标区封孔', 'target-hole', m => transferPolygonRegionMm(m(rect(0, 6000, 6000, 9000)), m(uShape), m(rect(0, 6000, 6000, 7000)))],
  ['划转过少', 'piece-too-small', m => transferPolygonRegionMm(m(square), m(right), m(rect(5999, 0, 6000, 6000)))],
  ['划转剩余碎片', 'piece-too-small', m => transferPolygonRegionMm(m(square), m(right), m(rect(1, 0, 6000, 6000)))],
  ['套索非整毫米交点', 'non-integer-intersection', m => transferPolygonRegionMm(m(square), m(right),
    m([p(4000, 1000), p(7000, 2000), p(4000, 3000)]))],
]

describe('非法输入必须结构化拒绝且不污染输入', () => {
  for (const index of [0, 1, 2, 7]) {
    const map = transform(index, index * 8237, -index * 15991)
    it.each(invalid)('变换 ' + index + ' · %s', (_name, code, run) => {
      const result = run(ring => {
        const copy = map(ring)
        copy.forEach(point => Object.freeze(point))
        Object.freeze(copy)
        return copy
      })
      expect(result).toMatchObject({ ok: false, code, reason: expect.stringMatching(/[一-龥]/) })
    })
  }
  it.each([NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, 0.5])(
    '坐标 %s 不得隐式取整或传到布尔运算', x => {
      const invalidPoint = p(x, 1000)
      expect(splitPolygonByOpenCurveMm(square, [invalidPoint, through[1]])).toMatchObject({ code: 'invalid-curve' })
      expect(mergeAdjacentPolygonsMm(square, [invalidPoint, ...right])).toMatchObject({ code: 'invalid-polygon' })
      expect(transferPolygonRegionMm(square, right, [...square, invalidPoint])).toMatchObject({ code: 'invalid-lasso' })
    },
  )
})
