import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { Euler, Ray, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, parseWorldBlueprint, polygonAreaMm2, projectFluidCenterlineSegmentMm,
  type PointMm, type WorldDocumentV2, type WorldPointMm,
} from '@sceneweave/core'
// Integration-only dependency. The two production kernels have no renderer imports.
import { buildRockArchetypeGeometry } from '../render/three/rock-archetypes.js'
import { unpairedRockEdges } from './excavation-weld.js'
import { advance, fluidRing, type FluidRing } from './fluid-geometry.js'
import { compileGeology } from './geology.js'
import { compileRockMassPlan } from './rock-mass.js'
import { createRockMassProtectionIndex } from './rock-mass-protection.js'
import { ROCK_DEG, rockBoxAttached, rockProxyBox, type RockSizeMm } from './rock-mass-shared.js'
import type { RockMassInstanceV3 } from './rock-mass-types.js'
import { ROCK_SHAPE_CONTRACTS, rockActualCrownMm } from './rock-shape-contract.js'
import { prepareSpatialScene } from './spatial-query.js'

type Triangle = { a: WorldPointMm; b: WorldPointMm; c: WorldPointMm }
const size = (r: RockMassInstanceV3): RockSizeMm => [r.scaleM[0] * 1000, r.scaleM[1] * 1000, r.scaleM[2] * 1000]
const point = (x: number, y: number) => ({ x, y })
const rectangle = (x: number, y: number, w: number, h: number) =>
  [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)]

function solve(doc: WorldDocumentV2) {
  const scene = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
  const view = scene.floors.find(v => v.floor.terrainDomain === 'patches')!
  const geology = compileGeology(scene)
  const plan = compileRockMassPlan(view, scene)
  const protection = createRockMassProtectionIndex(plan.protections)
  const floor = view.floor.id
  const host = (p: PointMm) => geology.terrainIntervalsAt(floor, p, 'host').find(s => s.bottom === 'floating-rock')
  const faces = [...geology.tiles(floor)].flatMap(t => t.facets)
  const edges = unpairedRockEdges(faces)
  let result = edges.next()
  while (!result.done) result = edges.next()
  expect(result.value.unmatched.size).toBe(0)
  const shells = faces.filter(f => f.kind === 'floating-rock')
  return { view, geology, plan, protection, floor, host, shells }
}
type Solved = ReturnType<typeof solve>

function sculpture(rock: RockMassInstanceV3) {
  const g = buildRockArchetypeGeometry(rock.archetype, 'high')
  const position = g.getAttribute('position'), index = g.getIndex()!
  const [w, d, h] = size(rock)
  const angles = new Euler(...rock.rotationRad, 'YXZ'), scale = new Vector3(w, h, d)
  const origin = rock.positionMm
  function world(p: Vector3): WorldPointMm {
    p.multiply(scale).applyEuler(angles)
    return { x: origin.x + p.x, y: origin.y + p.z, elevationMm: origin.elevationMm + p.y }
  }
  const contacts = ROCK_SHAPE_CONTRACTS[rock.archetype].rootContacts.map(p => world(new Vector3(...p)))
  const vertices = Array.from({ length: position.count }, (_, i) => world(new Vector3().fromBufferAttribute(position, i)))
  const faces: Triangle[] = []
  for (let i = 0; i < index.count; i += 3) {
    faces.push({ a: vertices[index.getX(i)], b: vertices[index.getX(i + 1)], c: vertices[index.getX(i + 2)] })
  }
  // Measure physical H/W from the scaled buffer itself. Also check the
  // visible height against the horizontal span along the rotated strike.
  g.computeBoundingBox()
  const span = g.boundingBox!.getSize(new Vector3()).multiply(scale)
  const strike = vertices.map(p => Math.cos(angles.y) * p.x - Math.sin(angles.y) * p.y)
  g.dispose()
  const heights = vertices.map(p => p.elevationMm)
  const tip = Math.min(...heights), crown = Math.max(...heights)
  return { rock, faces, contacts, tip, crown, ratio: span.y / span.x,
    rotatedRatio: (crown - tip) / (Math.max(...strike) - Math.min(...strike)) }
}
type Mesh = ReturnType<typeof sculpture>

// Include the exact intersections with the cut plane. Counting low
// vertices alone misses the broad ends of long triangles.
function section(faces: Triangle[], level: number, out: PointMm[]) {
  for (const { a, b, c } of faces) {
    if (Math.min(a.elevationMm, b.elevationMm, c.elevationMm) > level) continue
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      if (p.elevationMm <= level) out.push(p)
      if ((p.elevationMm < level) === (q.elevationMm < level)) continue
      const t = (level - p.elevationMm) / (q.elevationMm - p.elevationMm)
      out.push(point(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t))
    }
  }
}

function silhouette(shell: Triangle[], meshes: Mesh[], outer: FluidRing) {
  const low = Math.min(...meshes.map(m => m.tip), shell.reduce((z, { a, b, c }) =>
    Math.min(z, a.elevationMm, b.elevationMm, c.elevationMm), Infinity))
  const high = shell.reduce((z, { a, b, c }) => Math.max(z, a.elevationMm, b.elevationMm, c.elevationMm), -Infinity)
  const bottom: PointMm[] = []
  const cutoff = low + .1 * (high - low)
  section(shell, cutoff, bottom)
  for (const m of meshes) if (m.tip <= cutoff) section(m.faces, cutoff, bottom)
  function span(points: PointMm[], angle: number) {
    const c = Math.cos(angle), s = Math.sin(angle)
    let lo = Infinity, hi = -Infinity
    for (const p of points) {
      const u = p.x * c + p.y * s
      lo = Math.min(lo, u)
      hi = Math.max(hi, u)
    }
    return hi - lo
  }
  const ratios = Array.from({ length: 36 }, (_, j) => {
    const theta = j * Math.PI / 36
    return span(bottom, theta) / span(outer.points, theta)
  })
  return { low, high, x: ratios[0], y: ratios[18], worst: Math.max(...ratios) }
}

// Shoot upward through the actual triangulated solids at 250 mm intervals.
// A ray is covered only if a mesh occludes the host from below. Record
// intersection with the shell itself separately using crossing parity.
function bellyCoverage({ host, protection }: Solved, outer: FluidRing, meshes: Mesh[]) {
  const { x, y, width, height } = outer.bounds
  const step = 250, cols = Math.ceil(width / step), rows = Math.ceil(height / step)
  const x0 = x + step / 2, y0 = y + step / 2
  const samples = new Float64Array(cols * rows).fill(NaN)
  const radius = Math.sqrt(Math.abs(polygonAreaMm2(outer.points)) / Math.PI)
  let count = 0
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const p = point(x0 + i * step, y0 + j * step)
    if (!outer.contains(p) || outer.index.nearest(p, e => projectFluidCenterlineSegmentMm(e, p), .22 * radius)) continue
    const z = host(p)?.bottomElevationMm
    if (z === undefined || protection.intersects({
      minX: p.x, maxX: p.x, minY: p.y, maxY: p.y, minElevationMm: z, maxElevationMm: z,
    })) continue
    samples[j * cols + i] = z
    count++
  }
  const covered = new Set<number>(), embedded = new Set<number>()
  for (const { faces } of meshes) {
    const inside = new Set<number>()
    for (const { a, b, c } of faces) {
      const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - a.x, ey = c.y - a.y
      const det = dx * ey - dy * ex
      if (Math.abs(det) < 1e-9) continue
      const left = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - x0) / step))
      const right = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x, c.x) - x0) / step))
      const top = Math.max(0, Math.ceil((Math.min(a.y, b.y, c.y) - y0) / step))
      const bottom = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y, c.y) - y0) / step))
      for (let j = top; j <= bottom; j++) for (let i = left; i <= right; i++) {
        const k = j * cols + i
        if (!Number.isFinite(samples[k])) continue
        const x = x0 + step * i - a.x, y = y0 + step * j - a.y
        const u = (x * ey - y * ex) / det, v = (y * dx - x * dy) / det
        if (u < 0 || v < 0 || u + v > 1) continue
        const z = a.elevationMm + u * (b.elevationMm - a.elevationMm) + v * (c.elevationMm - a.elevationMm)
        if (z >= samples[k]) continue
        covered.add(k)
        if (!inside.delete(k)) inside.add(k)
      }
    }
    for (const k of inside) embedded.add(k)
  }
  // A good overall percentage must not hide a single bare panel.
  let largest = 0
  const missing = new Set<number>()
  samples.forEach((z, i) => { if (Number.isFinite(z) && !covered.has(i)) missing.add(i) })
  for (const start of missing) {
    missing.delete(start)
    const patch = [start]
    for (const i of patch) {
      for (const n of [i - cols, i + cols, i - 1, i + 1]) {
        if (Math.abs(i % cols - n % cols) <= 1 && missing.delete(n)) patch.push(n)
      }
    }
    largest = Math.max(largest, patch.length)
  }
  return { count, covered: covered.size, embedded: embedded.size, largestMm2: largest * step * step }
}

function ray(mesh: Mesh, p: PointMm) {
  const box = mesh.rock.proxyMm
  if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) return []
  const heights: number[] = []
  for (const { a, b, c } of mesh.faces) {
    const dx = b.x - a.x, dy = b.y - a.y, ex = c.x - a.x, ey = c.y - a.y
    const det = dx * ey - dy * ex
    if (Math.abs(det) < 1e-9) continue
    const x = p.x - a.x, y = p.y - a.y
    const u = (x * ey - y * ex) / det, v = (y * dx - x * dy) / det
    if (u < 0 || v < 0 || u + v > 1) continue
    heights.push(a.elevationMm + u * (b.elevationMm - a.elevationMm) + v * (c.elevationMm - a.elevationMm))
  }
  return heights
}

function sightline(camera: WorldPointMm, target: WorldPointMm) {
  const vector = (p: WorldPointMm) => new Vector3(p.x, p.elevationMm, p.y)
  const origin = vector(camera), hit = new Vector3()
  const beam = new Ray(origin, vector(target).sub(origin).normalize())
  return (faces: Triangle[]) => {
    let first = Infinity
    for (const { a, b, c } of faces) {
      if (beam.intersectTriangle(vector(a), vector(b), vector(c), false, hit)) first = Math.min(first, hit.distanceTo(origin))
    }
    return first
  }
}

function rimCoverage({ host, protection }: Solved, outer: FluidRing, meshes: Mesh[]) {
  const drops: number[] = []
  for (const m of meshes) {
    const r = m.rock
    if (!r.id.endsWith(':lip')) continue
    const top = host(r.positionMm)!.topElevationMm
    const [pitch, yaw, roll] = r.rotationRad
    const predicted = r.positionMm.elevationMm + rockActualCrownMm(r.archetype, size(r), pitch, roll)
    expect(predicted).toBeGreaterThanOrEqual(m.crown - 1)
    expect(r.scaleM[1]).toBeGreaterThanOrEqual(1.6)
    expect(r.scaleM[1]).toBeLessThanOrEqual(2.8)
    const [x, y] = r.id.split(':').slice(-3, -1).map(Number)
    const normal = point(Math.sin(yaw), Math.cos(yaw))
    const outward = (p: PointMm) => normal.x * (p.x - x) + normal.y * (p.y - y)
    // A fit can slide along the edge. Sample the lip opposite its final
    // centre, especially on the sloping sides of the main island.
    const shore = advance(r.positionMm, normal, -outward(r.positionMm) - 25)
    const edgeDrop = host(shore)!.topElevationMm - m.crown
    expect(edgeDrop).toBeGreaterThanOrEqual(60)
    expect(edgeDrop).toBeLessThanOrEqual(140)
    const wrap = m.faces.reduce((max, f) => Math.max(max, outward(f.a), outward(f.b), outward(f.c)), -Infinity)
    expect(wrap).toBeGreaterThanOrEqual(400)
    expect(wrap).toBeLessThanOrEqual(1000)
    drops.push(top - m.crown)
  }
  // Follow the authored coast in order. Check a minimum lip's complete
  // rotated footprint before asking for a visible crown on the edge.
  let clear = 0, hit = 0, gap = 0, longest = 0, first = 0, atStart = true
  for (const edge of outer.edges) for (let s = 125; s < edge.lengthMm; s += 250) {
    const p = advance(edge.startMm, edge.flow, s)
    const top = host(advance(p, edge.outward, -25))?.topElevationMm
    if (top === undefined) continue
    const probe = rockProxyBox({ ...advance(p, edge.outward, -90), elevationMm: top - 550 },
      [1200, 1600, 1000], [0, Math.atan2(edge.outward.x, edge.outward.y), 2 * ROCK_DEG])
    if (!protection.intersects(probe)) {
      clear++
      if (!meshes.some(m => ray(m, p).some(z => z >= top - 550))) {
        gap += 250
        if (atStart) first = gap
        longest = Math.max(longest, gap)
        continue
      }
      hit++
    }
    atStart = false
    gap = 0
  }
  return { clear, hit, longest: Math.max(longest, first + gap), lips: drops.length,
    min: Math.min(...drops), max: Math.max(...drops) }
}

function medianOf(values: number[]) {
  values.sort((a, b) => a - b)
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2
}

function measure(solved: Solved, outer: FluidRing, id: string) {
  const meshes = solved.plan.instances.filter(i => i.hostId === id).map(sculpture)
  const shell = solved.shells.filter(f => f.entityId === id)
  const radius = Math.sqrt(Math.abs(polygonAreaMm2(outer.points)) / Math.PI)
  const belly = meshes.filter(({ rock }) =>
    !outer.index.nearest(rock.positionMm, e => projectFluidCenterlineSegmentMm(e, rock.positionMm), .22 * radius))
  const median = medianOf(belly.map(m => m.ratio))
  const rotated = medianOf(belly.map(m => m.rotatedRatio))
  const roots = meshes.filter(m => m.rock.archetype === 'island-spine').sort((a, b) => a.tip - b.tip)
  const width = silhouette(shell, meshes, outer)
  const coverage = bellyCoverage(solved, outer, meshes)
  const rim = rimCoverage(solved, outer, meshes)
  return { meshes, roots, width, median, rotated, coverage, rim }
}

function checkIsland(solved: Solved, outer: FluidRing, id: string) {
  const metrics = measure(solved, outer, id)
  const { meshes, roots, width, median, coverage, rim } = metrics
  expect(solved.plan.instances.length).toBeLessThanOrEqual(480)
  expect(roots.length).toBeGreaterThanOrEqual(1)
  expect(roots.length).toBeLessThanOrEqual(3)
  expect(width.high).toBeGreaterThan(width.low)
  expect(width.x).toBeGreaterThan(0)
  expect(width.y).toBeGreaterThan(0)
  expect(width.worst).toBeLessThanOrEqual(.30)
  expect(width.low).toBe(roots[0].tip)
  for (const root of roots) {
    const tip = root.faces.flatMap(f => [f.a, f.b, f.c]).find(p => p.elevationMm === root.tip)!
    expect(solved.host(tip)!.bottomElevationMm).toBeGreaterThan(root.tip)
    expect(meshes.some(m => m !== root && ray(m, tip).some(z => z <= root.tip))).toBe(false)
  }
  expect(median).toBeGreaterThanOrEqual(.55)
  expect(median).toBeLessThanOrEqual(1.05)
  expect(metrics.rotated).toBeGreaterThanOrEqual(.55)
  expect(coverage.count).toBeGreaterThan(500)
  expect(coverage.covered / coverage.count).toBeGreaterThanOrEqual(.95)
  expect(coverage.embedded / coverage.count).toBeGreaterThanOrEqual(.95)
  expect(rim.lips).toBeGreaterThan(5)
  expect(rim.min).toBeGreaterThanOrEqual(60)
  expect(rim.max).toBeLessThanOrEqual(140)
  expect(rim.clear).toBeGreaterThan(50)
  expect(rim.hit / rim.clear).toBeGreaterThanOrEqual(.95)
  expect(rim.longest).toBeLessThanOrEqual(1500)
  for (const { rock, contacts } of meshes) {
    expect(solved.protection.intersects(rock.proxyMm), rock.id).toBe(false)
    expect(rockBoxAttached(solved.geology, solved.floor, rock.positionMm, rock.proxyMm), rock.id).toBe(true)
    const supported = contacts.filter(p => solved.geology.terrainIntervalsAt(solved.floor, p, 'excavated').some(s =>
      s.bottomEntityId === id && s.bottomElevationMm < p.elevationMm && p.elevationMm < s.topElevationMm))
    expect(supported.length, rock.id).toBeGreaterThanOrEqual(2)
    if (rock.id.endsWith(':lip') || rock.id.endsWith(':rim')) {
      const degrees = Math.abs(rock.rotationRad[2]) / ROCK_DEG
      expect(degrees).toBeGreaterThanOrEqual(2)
      expect(degrees).toBeLessThanOrEqual(2.5)
    }
  }
  return metrics
}

function checkTips(solved: Solved, roots: Mesh[], depth: number, minimum: number) {
  expect(roots.length).toBeGreaterThanOrEqual(2)
  const top = solved.host(roots[0].rock.positionMm)!.topElevationMm
  const available = Math.min(depth, top - minimum)
  expect((top - roots[0].tip) / available).toBeGreaterThanOrEqual(.95)
  for (const { tip } of roots.slice(1)) {
    const separation = (tip - roots[0].tip) / available
    expect(separation).toBeGreaterThanOrEqual(.15)
    expect(separation).toBeLessThanOrEqual(.28)
  }
}

function synthetic(pieces: PointMm[][], depthMm = 18000) {
  const doc = createBlankWorld({ widthMm: 66000, heightMm: 48000 })
  const floor = doc.floors[0]
  floor.elevationMm = 22000
  floor.terrainDomain = 'patches'
  doc.terrainAreas = pieces.map((polygonMm, i) => ({
    id: 'piece' + i, floorId: floor.id, kind: 'ground', priority: 1, elevationMm: 22000, polygonMm,
    visibility: 'public', material: 'ground-rock', groundSupport: { mode: 'floating', depthMm, shell: 'contour', seed: 831 },
  }))
  return doc
}

describe('transformed floating islands', () => {
  it('measures the complete published shell and high-detail sculptures on each of the three islands', () => {
    const url = new URL('../../../public/assets/home-scenes/projects/sky-island.sceneweave2.zip', import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const solved = solve(doc)
    const bridge = solved.plan.protections.find(p => p.sourceId === 'bridge-152' && p.boxMm.minElevationMm === 21050)
    expect(bridge).toBeDefined()
    for (const id of ['area-146', 'area-147', 'area-148']) {
      const area = doc.terrainAreas.find(a => a.id === id)!
      const { roots, meshes, coverage } = checkIsland(solved, fluidRing(area.polygonMm), id)
      expect(coverage.largestMm2).toBeLessThanOrEqual(1_000_000)
      if (id === 'area-146') checkTips(solved, roots, 18600, 7030)
      if (id === 'area-148') {
        const at = point(85515, 27125)
        const z = solved.host(at)!.bottomElevationMm
        const deck = bridge!.boxMm
        const repairs = meshes.filter(({ rock: r }) => r.id.endsWith(':repair') && r.archetype === 'fissured-block' &&
          r.proxyMm.minY <= deck.maxY && r.proxyMm.maxY >= deck.minY && r.proxyMm.minX <= deck.maxX &&
          r.proxyMm.maxX >= deck.minX && r.proxyMm.maxElevationMm < deck.minElevationMm)
        expect(repairs.some(m => ray(m, at).some(h => h <= Math.min(z, 18053)))).toBe(true)
        const firstHit = sightline(doc.cameraViewpoints![3].positionMm, { ...at, elevationMm: 18053 })
        const shellHit = firstHit(solved.shells)
        expect(Number.isFinite(shellHit)).toBe(true)
        expect(Math.min(...repairs.map(m => firstHit(m.faces)))).toBeLessThan(shellHit)
      }
    }
    expect(Math.min(...solved.shells.flatMap(f => [f.a.elevationMm, f.b.elevationMm, f.c.elevationMm]))).toBeGreaterThan(7030)
    expect(Math.min(...solved.plan.instances.map(r => r.proxyMm.minElevationMm))).toBeGreaterThanOrEqual(7030)
  })

  it('keeps a broad, symmetric plateau pointed at the bottom', () => {
    const polygon = rectangle(5000, 6000, 52000, 35000)
    const solved = solve(synthetic([polygon]))
    const { roots } = checkIsland(solved, fluidRing(polygon), 'piece0')
    checkTips(solved, roots, 18000, 4000)
  })

  it('fits an asymmetric concavity against a lower floor and a cloud band', () => {
    const polygon = [[4, 6], [55, 6], [56, 31], [42, 31], [42, 41], [29, 41], [25, 33], [4, 33]]
      .map(([x, y]) => point(x * 1000, y * 1000))
    const doc = synthetic([polygon])
    doc.floors.push({ ...doc.floors[0], index: -1, id: 'lower', elevationMm: 6200, terrainDomain: 'continuous' })
    doc.environment.sky = { lowClouds: [{ baseElevationMm: 5400, thicknessMm: 2000 }] }
    const solved = solve(doc)
    const { roots, meshes } = checkIsland(solved, fluidRing(polygon), 'piece0')
    checkTips(solved, roots, 18000, 8400)
    expect(meshes.every(m => m.rock.proxyMm.minElevationMm >= 8400)).toBe(true)
    expect(solved.host(point(49500, 36500))).toBeUndefined()
  })

  it.each([91, 831])('covers the shallow belly between a dome and high clouds at seed %i', seed => {
    const polygon = rectangle(8000, 8000, 40000, 22000)
    const doc = synthetic([polygon], 9000)
    doc.terrainAreas[0].groundSupport = { mode: 'floating', depthMm: 9000, shell: 'contour', seed, profile: 'rugged' }
    doc.floors.push({ ...doc.floors[0], id: 'lower', index: -1, elevationMm: 0, terrainDomain: 'continuous' })
    doc.enclosures = [{ id: 'glass', floorId: 'lower', centerMm: point(10000, 19000), baseElevationMm: 500,
      shape: { kind: 'dome', radiusMm: 3900, heightMm: 19500 }, rotationDeg: 0, sealMedium: true,
      frame: 'minimal', visibility: 'public' }]
    doc.environment.sky = { lowClouds: [{ baseElevationMm: 11500, thicknessMm: 2500 }] }
    const solved = solve(doc)
    const { roots, meshes } = checkIsland(solved, fluidRing(polygon), 'piece0')
    checkTips(solved, roots, 9000, 14450)
    expect(solved.plan.protections.some(p => p.sourceId === 'glass')).toBe(true)
    expect(meshes.every(m => m.rock.proxyMm.minElevationMm >= 14450)).toBe(true)
  })

  it('keeps the complete through-shaft clear across four merged paints', () => {
    const solved = solve(synthetic([
      rectangle(3000, 3000, 34000, 12500), rectangle(3000, 21500, 34000, 12500),
      rectangle(3000, 15500, 13000, 6000), rectangle(24000, 15500, 13000, 6000),
    ]))
    const outlines = solved.geology.patchOutlines(solved.floor)
    expect(outlines).toHaveLength(1)
    expect(outlines[0]).toHaveLength(2)
    const { meshes, roots } = checkIsland(solved, fluidRing(outlines[0][0]), 'piece0')
    // Only 6.2 m of bearing rock remains beside the shaft. The host must
    // support at least 76% of the usable depth of the local massif.
    const bearing = solved.host(roots[0].rock.positionMm)!
    const depth = (bearing.topElevationMm - bearing.bottomElevationMm) / .76
    expect(depth).toBeGreaterThan(8000)
    checkTips(solved, roots, depth, 4000)
    expect(solved.host(point(20000, 18500))).toBeUndefined()
    expect(meshes.some(({ rock: { proxyMm: b } }) =>
      b.minX < 24000 && b.maxX > 16000 && b.minY < 21500 && b.maxY > 15500)).toBe(false)
  })

  it('seats the original full-size slab below a coastal road and fits an independent crown in the free strip', () => {
    const doc = synthetic([rectangle(5000, 6000, 48000, 30000)], 16000)
    const bare = solve(doc)
    doc.paths = [{ id: 'coast', floorId: doc.floors[0].id, kind: 'road',
      centerlineMm: [point(8000, 9300), point(50000, 9300)], widthMm: 2200, elevationMm: 22000,
      material: 'path-gravel', visibility: 'public' }]
    const { plan, protection } = solve(doc)
    const slabs = bare.plan.instances.filter(r => r.id.endsWith(':rim') && r.positionMm.x > 10000 &&
      r.positionMm.x < 48000 && r.proxyMm.minY < 5700 && r.proxyMm.maxElevationMm === 21940)
    expect(slabs.length).toBeGreaterThanOrEqual(7)
    for (const slab of slabs) {
      const fitted = plan.instances.find(r => r.id === slab.id)!
      expect(fitted.scaleM).toEqual(slab.scaleM)
      expect(fitted.proxyMm.maxElevationMm).toBeLessThan(21250)
      expect(fitted.proxyMm.minY).toBeLessThan(5700)
      expect(protection.intersects(fitted.proxyMm)).toBe(false)
    }
    const collars = plan.instances.filter(r => r.id.endsWith(':lip') && r.proxyMm.minY < 5600 &&
      r.positionMm.x > 10000 && r.positionMm.x < 48000)
    expect(collars.length).toBeGreaterThanOrEqual(7)
    for (const rock of collars) {
      expect(protection.intersects(rock.proxyMm)).toBe(false)
      expect(sculpture(rock).crown).toBeGreaterThanOrEqual(21860)
    }
  })
})
