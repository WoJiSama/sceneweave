import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type PointMm } from '@sceneweave/core'
import { fluidRing } from './fluid-geometry.js'
import { floatingClearanceRisk, prepareShell, type GroundPatch } from './floating.js'
import { buildFloatingShell, buildFloatingShellSteps } from './floating-shell.js'
import { islandMorphology } from './island-morphology.js'
import { normalOf } from './escarpment.js'
import { prepareCavity, prepareHost } from './excavation.js'

const point = (x: number, y: number): PointMm => ({ x, y })
const ring = (points: [number, number][]) => fluidRing(points.map(([x, y]) => point(x, y)))
const rect = (x: number, y: number, w: number, h: number) => ring([[x, y], [x + w, y], [x + w, y + h], [x, y + h]])

function make(...rings: ReturnType<typeof ring>[]) {
  return buildFloatingShell({ rings, depth: 8000, extent: 3800, seed: 9,
    base: (_, thickness) => 22000 - thickness, suspendedAt: () => true })
}

function checkCoverage(shell: ReturnType<typeof make>, outer: ReturnType<typeof ring>, ...holes: ReturnType<typeof ring>[]) {
  const box = outer.bounds
  for (let x = box.x + 33; x < box.x + box.width; x += 479) {
    for (let y = box.y + 53; y < box.y + box.height; y += 381) {
      const p = point(x, y)
      const covered = outer.contains(p) && !holes.some(hole => hole.contains(p))
      const face = shell.faceAt(p)
      expect(!!face, JSON.stringify(p)).toBe(covered)
      if (covered) expect(shell.level(p)).toBeGreaterThanOrEqual(14000)
    }
  }
  const edges = new Map<string, number>()
  const key = (p: PointMm) => Math.round(p.x * 1e5) + '/' + Math.round(p.y * 1e5)
  const outline = new Set([outer, ...holes].flatMap(ring => ring.edges.map(e =>
    [key(e.startMm), key(e.endMm)].sort().join('|'))))
  for (const { a, b, c } of shell.faces) {
    expect((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)).toBeLessThan(0)
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const edge = [key(from), key(to)].sort().join('|')
      edges.set(edge, (edges.get(edge) ?? 0) + 1)
    }
  }
  expect(new Set([...edges].filter(([, count]) => count !== 2).map(([edge]) => edge))).toEqual(outline)
}

describe('contour-aligned floating rock', () => {
  it('keeps a continuous, monotone coast-to-tip profile and a reproducible offset over 200 seeds', () => {
    const coast = rect(3000, 3000, 52000, 35000)
    const offsets = new Set<string>()
    for (let seed = 0; seed < 200; seed++) {
      const shape = islandMorphology([coast], seed)
      expect(islandMorphology([coast], seed).roots).toEqual(shape.roots)
      const [primary, ...secondary] = shape.roots
      const { x, y } = primary.point
      offsets.add(Math.round(x) + '/' + Math.round(y))
      expect(Math.hypot(x - 29000, y - 20500)).toBeGreaterThan(1800)
      expect(secondary.length).toBeGreaterThanOrEqual(1)
      for (const root of secondary) {
        const gap = primary.fraction - shape.sample(root.point).fraction
        expect(gap).toBeGreaterThanOrEqual(.15)
        expect(gap).toBeLessThanOrEqual(.28)
      }
      let last = 0
      for (let j = 0; j <= 100; j++) {
        const { inward, fraction } = shape.sample(point(x, 3000 + (y - 3000) * j / 100))
        if (j && (fraction < last - 1e-9 || fraction - last > .025)) throw new Error('Depth jump at seed ' + seed)
        const [low, high] = inward <= .15 ? [.15, .35] : inward <= .35 ? [.3, .55] : inward <= .72 ? [.45, .78] : [.6, 1]
        if (fraction < low || fraction > high) throw new Error('Taper outside band at seed ' + seed)
        last = fraction
      }
      expect(last).toBeGreaterThanOrEqual(.95)
    }
    expect(offsets.size).toBe(200)
  })

  it('retains the perimeter and first bevel on a deep island with a short, varied vertical seam', () => {
    const coast = rect(1500, 1500, 48000, 35000)
    const shell = buildFloatingShell({ rings: [coast], depth: 18600, extent: 16000, seed: 34,
      base: (_, thickness) => 26000 - thickness, suspendedAt: () => true })
    const lips = coast.points.map(p => 26000 - shell.level(p)!)
    expect(Math.max(...lips)).toBeLessThanOrEqual(150)
    expect(Math.min(...lips)).toBeGreaterThanOrEqual(85)
    expect(new Set(lips).size).toBe(4)
    expect(shell.level(point(20000, 2100))).toBeLessThan(25200)
    expect(shell.level(point(20000, 1499))).toBeUndefined()
    const vertices = shell.faces.flatMap(f => [f.a, f.b, f.c])
    const bottom = Math.min(...vertices.map(v => v.elevationMm))
    const low = vertices.filter(v => v.elevationMm <= bottom + .1 * (26000 - bottom))
    expect(Math.max(...low.map(v => v.x)) - Math.min(...low.map(v => v.x))).toBeLessThan(.30 * 48000)
    expect(Math.max(...low.map(v => v.y)) - Math.min(...low.map(v => v.y))).toBeLessThan(.30 * 35000)
  })

  it.each(['weathered', 'rugged', 'terraced'] as const)('breaks the central apex into offset ridges on a symmetric %s island', profile => {
    const outer = rect(0, 0, 32000, 24000)
    const shape = (seed: number) => buildFloatingShell({
      rings: [outer], depth: 8000, extent: 11040, seed, profile,
      base: (_, t) => 22000 - t, suspendedAt: () => true,
    })
    const seed = profile === 'weathered' ? 9 : profile === 'rugged' ? 10 : 11
    const shell = shape(seed)
    checkCoverage(shell, outer)
    expect(shell.faces).toEqual(shape(seed).faces)
    expect(shape(seed + 1).level(point(14000, 12000))).not.toBeCloseTo(shell.level(point(14000, 12000))!, 1)
    const vertices = new Set(shell.faces.flatMap(f => [f.a, f.b, f.c]))
    const minima = new Set([...vertices].filter(v => v.elevationMm < 17000))
    for (const { a, b, c } of shell.faces) {
      const low = Math.min(a.elevationMm, b.elevationMm, c.elevationMm)
      for (const p of [a, b, c]) if (p.elevationMm > low) minima.delete(p)
    }
    const [deepest, ...peaks] = [...minima].sort((a, b) => a.elevationMm - b.elevationMm)
    expect(Math.hypot(deepest.x - 16000, deepest.y - 12000)).toBeGreaterThan(1200)
    expect(peaks.some(p => Math.hypot(deepest.x - p.x, deepest.y - p.y) > 4000 &&
      p.elevationMm > deepest.elevationMm + 150 && shell.level(point((p.x + deepest.x) / 2, (p.y + deepest.y) / 2))! >
      p.elevationMm + 350)).toBe(true)
  })

  it('repairs the long diagonal of the western sky island band', () => {
    const coast = ring([[26, 26], [28, 19], [32, 16], [32, 12], [41, 10], [47, 6], [56, 7], [59, 10], [68, 10], [72, 14],
      [71, 18], [77, 22], [76, 27], [79, 31], [74, 34], [73, 39], [67, 40], [66, 43], [57, 43], [54, 46], [47, 44], [41, 45],
      [39, 42], [32, 41], [31, 36], [25, 34], [27, 30]].map(([x, y]) => [x * 1000, y * 1000]))
    const area = coast.edges.reduce((sum, { startMm: a, endMm: b }) => sum + a.x * b.y - b.x * a.y, 0) / 2
    const extent = Math.sqrt(area / Math.PI) * .8
    const lift = (flat: boolean, cacheScope: string) => buildFloatingShell({
      rings: [coast], depth: 17700, extent, seed: 131, profile: 'weathered', cacheScope,
      base: (_, t) => flat ? 22000 : 22000 - t, suspendedAt: () => true,
    })
    const shell = lift(false, 'west')
    const original = lift(true, 'west')
    expect(original.faces).toEqual(lift(true, 'fresh').faces)
    expect(shell.faces).toEqual(lift(false, 'west').faces)
    const vertices = (s: typeof shell) => new Set(s.faces.flatMap(f => [f.a, f.b, f.c]).map(p => p.x + '/' + p.y))
    expect(vertices(shell)).toEqual(vertices(original))
    expect(shell.faces).toHaveLength(original.faces.length)
    const unflipped = shell.protect!(() => true)
    const minimumAltitude = (s: typeof shell) => Math.min(...s.faces.filter(f =>
      [f.a, f.b, f.c].every(p => [47119.35, 34814.11, 39339.87, 42582.477].some(x => Math.abs(p.x - x) < .001)))
      .map(({ a, b, c }) => {
        const longest = Math.max(...[[a, b], [b, c], [c, a]].map(([u, v]) => Math.hypot(v.x - u.x, v.y - u.y)))
        return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / longest
      }))
    expect(minimumAltitude(unflipped)).toBeCloseTo(65, 0)
    expect(minimumAltitude(shell)).toBeGreaterThan(900)
    function angle(s: typeof shell, x: number, y: number) {
      const pair = s.faces.filter(f => [x, y].every(v => [f.a, f.b, f.c].some(p => Math.abs(p.x - v) < .001)))
      expect(pair).toHaveLength(2)
      const [n, m] = pair.map(normalOf)
      return Math.acos(n.x * m.x + n.y * m.y + n.z * m.z) * 180 / Math.PI
    }
    expect(angle(unflipped, 47119.35, 34814.11)).toBeCloseTo(54.66, 2)
    const after = angle(shell, 39339.87, 42582.477)
    expect(after).toBeCloseTo(13.38, 2)
    expect(after).toBeLessThan(20)
    const crossing = point(42434.8, 41353.84)
    expect(unflipped.level(crossing)! - shell.level(crossing)!).toBeCloseTo(719, 0)

    // A narrow deck between knots would lose its 2.2 m clearance.
    const doc = createBlankWorld({ widthMm: 86000, heightMm: 51000 })
    const floor = doc.floors[0]
    floor.terrainDomain = 'patches'
    floor.elevationMm = 22000
    doc.terrainAreas = [{ id: 'sky', floorId: floor.id, visibility: 'public', kind: 'ground', material: 'ground-rock',
      elevationMm: 22000, priority: 1, polygonMm: coast.points,
      groundSupport: { mode: 'floating', profile: 'weathered', shell: 'contour', depthMm: 17700, seed: 131 } }]
    const view = filterWorldForAudience(doc, 'gm')
    const clear = prepareHost(view, [], () => undefined).patches[0].shell!
    const deck = prepareHost(view, [], (p, _, margin = 0) =>
      Math.hypot(p.x - 42400, p.y - 41400) <= margin ? 17800 : undefined).patches[0].shell!
    const tunnel = prepareCavity({ id: 'tunnel', floorId: floor.id, terrainFloorId: floor.id, visibility: 'public',
      bottomElevationMm: 18700, clearHeightMm: 2100, polygonMm: rect(41700, 41100, 1500, 720).points })
    const mine = prepareHost(view, [tunnel], () => undefined)
    expect(angle(clear, 39339.87, 42582.477)).toBeLessThan(20)
    expect(deck.level(crossing)).toBeCloseTo(unflipped.level(crossing)!, 4)
    expect(deck.level(crossing)! - 17800).toBeGreaterThan(2200)
    expect(mine.patches[0].shell!.level(crossing)).toBeCloseTo(unflipped.level(crossing)!, 4)
    expect(mine.intervals(crossing)[0].bottomElevationMm).toBe(20800)
    expect(clear.level(crossing)).toBeCloseTo(shell.level(crossing)!, 4)
  })

  it('G08 respects a crescent and produces separate deep lobes below a narrow neck', () => {
    const crescent = ring([[0, 2500], [2500, 0], [7500, 0], [10000, 2500], [7500, 1500],
      [4000, 2800], [3200, 4500], [4000, 6200], [7500, 7500], [10000, 6500], [7500, 9000], [2500, 9000], [0, 6500]])
    checkCoverage(make(crescent), crescent)

    const dumbbell = ring([[0, 0], [8000, 0], [8000, 3650], [10000, 3650], [10000, 0], [18000, 0],
      [18000, 8000], [10000, 8000], [10000, 4350], [8000, 4350], [8000, 8000], [0, 8000]])
    const shell = make(dumbbell)
    const shape = islandMorphology([dumbbell], 9)
    expect(shape.roots.filter(r => r.fraction >= .95)).toHaveLength(2)
    expect(shape.sample(point(9000, 4000)).fraction).toBeLessThan(.35)
    checkCoverage(shell, dumbbell)
    expect(shell.level(point(4000, 4000))).toBeLessThan(16500)
    expect(shell.level(point(14000, 4000))).toBeLessThan(16500)
    expect(shell.level(point(9000, 4000))).toBeGreaterThan(20000)
    expect(shell.level(point(9000, 5000))).toBeUndefined()
    expect(shell.faces).toEqual(make(dumbbell).faces)
  })

  it('G09 preserves holes and the exact authored perimeter, with an inset soil collar', () => {
    const outer = rect(0, 0, 16000, 11500)
    const holes = [rect(3500, 2500, 2600, 4000), rect(8800, 2000, 3200, 5000)]
    const shell = make(outer, ...holes)
    const shape = islandMorphology([outer, ...holes], 9)
    expect(shape.distance(point(3330, 4000))).toBe(170)
    expect(shape.roots.every(root => shape.contains(root.point))).toBe(true)
    checkCoverage(shell, outer, ...holes)
    expect(shell.level(point(3800, 3500))).toBeUndefined()
    expect(shell.level(point(3500, 4000))).toBeCloseTo(21824)
    expect(shell.level(point(0, 5600))).toBeCloseTo(21824)
    expect(shell.level(point(0, 5600))).toBeGreaterThan(shell.level(point(250, 5600))!)
  })

  it('triangulates staggered concave boundaries independently of map origin', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const origin = seed * 1e6
      const count = 28 + 2 * seed
      const boundary = ring(Array.from({ length: count }, (_, i) => {
        const theta = 2 * Math.PI * i / count
        const r = 13000 + 2300 * Math.cos(i * 2.59 + seed) + 500 * Math.cos(i * .76)
        return [Math.round(origin + r * Math.cos(theta)), Math.round(origin + r * Math.sin(theta))]
      }))
      const hole = rect(origin - 2200, origin - 4800, 4500, 6900)
      const shell = make(boundary, hole)
      expect(shell.faces.length).toBeLessThan(3000)
      expect(shell.level(point(origin + 6000, origin))).toBeDefined()
      expect(shell.level(point(origin, origin))).toBeUndefined()
    }
  })

  it('protects legacy clearances and resamples new elevation against the cached plan', () => {
    const outer = rect(0, 0, 18000, 12000)
    const contour = (top: (p: PointMm) => number) => buildFloatingShellSteps({
      rings: [outer], depth: 8000, extent: 3800, seed: 9, cacheScope: 'test/gm/upper',
      base: (p, thickness) => top(p) - thickness, suspendedAt: () => true,
    })
    const patch: GroundPatch = {
      rings: [outer], support: { mode: 'auto' }, maxDepthMm: 8000, contains: outer.contains,
      suspendedAt: () => true, baseAtVertex: (_, elevation) => elevation - 500, contour,
    }
    const p = point(7434, 8446)
    const before = prepareShell(patch, () => 22000)
    expect(before?.level(p)).toBeDefined()
    expect(prepareShell(patch, () => 22000, true)).toBeUndefined()
    patch.support = { mode: 'auto', shell: 'contour' }
    const after = prepareShell(patch, () => 32000, true)
    expect(after?.level(p)).toBeCloseTo(before!.level(p)! + 10000)
    patch.support = { mode: 'auto', shell: 'legacy' }
    expect(prepareShell(patch, () => 22000)).toBeUndefined()
  })

  it('retains a legacy shell above bridge, loose assets and a sealed structure with uncertain clearance', () => {
    const doc = createBlankWorld({ widthMm: 30000, heightMm: 30000 })
    const view = filterWorldForAudience(doc, 'gm')
    const floorId = view.floor.id
    view.paths = [{
      id: 'bridge', floorId, kind: 'bridge', elevationMm: 14000, widthMm: 1200, material: 'bridge-timber',
      visibility: 'public', centerlineMm: [point(1500, 3000), point(9000, 3000)], toElevationMm: 16500,
    }]
    view.props = [{
      id: 'crate', floorId, category: 'crate', positionMm: point(13000, 13000), rotationDeg: 0,
      sizeMm: { width: 1200, depth: 1200, height: 1300 }, name: 'Crate', elevationMm: 0, visibility: 'public', layer: 'object',
    }]
    view.enclosures = [{
      id: 'greenhouse', floorId, visibility: 'public', centerMm: point(24000, 24000), baseElevationMm: 12500,
      shape: { kind: 'dome', radiusMm: 1400, heightMm: 4600 }, rotationDeg: 0, sealMedium: true, frame: 'minimal',
    }]
    const risk = floatingClearanceRisk([view], () => 15200)
    const under = (x: number, y: number) => risk('island', { x, y, width: 1600, height: 1600 }, 14500, 22000)
    expect(under(3000, 2800)).toBe(true)
    expect(under(12600, 12600)).toBe(true)
    expect(under(23400, 23400)).toBe(true)
    expect(under(3000, 17000)).toBe(false)
    expect(risk('island', { x: 12600, y: 12600, width: 1600, height: 1600 }, 18000, 22000)).toBe(false)
  })
})
