import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterSceneForAudience, parseWorldBlueprint,
  type Audience, type PointMm, type WorldDocumentV2,
} from '@sceneweave/core'
import { mix, mixPoint } from './fluid-geometry.js'
import { compileGeology, type GeologyV2 } from './geology.js'
import { encodeHeightfieldRle } from './heightfield.js'
import { effectiveBridgeDeck, terrainPathSpans } from './provider.js'
import { compileRockMassPlan } from './rock-mass.js'
import { hasRockMassHosts, hasSteepHeightfieldHost } from './rock-mass-eligibility.js'
import { createRockMassProtectionIndex, protectionIntersectsBox, rockProtectionIndex } from './rock-mass-protection.js'
import { ROCK_DEG, rockTileKey, type RockCandidate } from './rock-mass-shared.js'
import { collectSlopeRockCandidates } from './rock-mass-slopes.js'
import type { RockMassInstanceV3 } from './rock-mass-types.js'
import { ROCK_SHAPE_CONTRACTS } from './rock-shape-contract.js'
import { compileSpatialQuery, prepareSpatialScene } from './spatial-query.js'

const point = (x: number, y: number) => ({ x, y })
const ridge = (_x: number, y: number) => Math.min(8000, Math.max(0, 19000 - y))
const cone = (x: number, y: number) =>
  Math.min(14000, Math.max(0, (4400 - Math.hypot(x - 33000, y - 18000)) * Math.tan(80 * ROCK_DEG)))

function synthetic(height = ridge, seed = 0) {
  const doc = createBlankWorld({ widthMm: 64000, heightMm: 32000 })
  const floor = doc.floors[0]
  const cols = 129, rows = 65, cellSizeMm = 500
  const z = Array.from({ length: rows * cols }, (_, i) => height(i % cols * cellSizeMm, Math.floor(i / cols) * cellSizeMm))
  floor.heightfield = { originMm: point(0, 0), cols, rows, cellSizeMm, rleMm: encodeHeightfieldRle(z) }
  floor.terrainDomain = 'continuous'
  doc.environment.landscape = { baseFloorId: floor.id, seed }
  return doc
}

function published(name: string) {
  const url = new URL(`../../../public/assets/home-scenes/projects/${name}.sceneweave2.zip`, import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
}

function solve(doc: WorldDocumentV2, audience: Audience = 'player') {
  const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
  const view = scene.floors[0]
  const geology = compileGeology(scene)
  const plan = compileRockMassPlan(view, scene)
  const ribs = plan.instances.filter(i => i.hostKind === 'heightfield')
  function candidates(scale = 1) {
    const out: RockCandidate[] = []
    collectSlopeRockCandidates(view, geology, out, scale, rockProtectionIndex(view, scene), scene)
    return out
  }
  return { scene, view, plan, geology, ribs, candidates }
}

// Independently construct the world-space basis of the YXZ transform.
function axes(i: RockMassInstanceV3) {
  const [p, y, r] = i.rotationRad
  const a = Math.cos(y), b = Math.sin(y), c = Math.cos(p), d = Math.sin(p), u = Math.cos(r), v = Math.sin(r)
  return [[a * u + b * d * v, -b * u + a * d * v, c * v],
    [-a * v + b * d * u, b * v + a * d * u, c * u], [b * c, a * c, -d]]
}

function burial(i: RockMassInstanceV3, g: GeologyV2, [x, y, z]: readonly number[]) {
  const [width, depth, height] = i.scaleM
  const [right, up, normal] = axes(i)
  const delta = (j: number) => 1000 * (x * width * right[j] + y * height * up[j] + z * depth * normal[j])
  const p = i.positionMm
  const span = g.terrainIntervalsAt(i.floorId, point(p.x + delta(0), p.y + delta(1)), 'excavated').at(-1)
  if (span?.top !== 'ground' || span.topCliffId || (span.entityId ?? i.floorId) !== i.hostId
    || span.bottomElevationMm >= p.elevationMm + delta(2)) throw new Error('Lost slope host ' + i.id)
  return span.topElevationMm - p.elevationMm - delta(2)
}

function verify({ geology, plan, ribs }: ReturnType<typeof solve>) {
  expect(plan.instances.length).toBeLessThanOrEqual(480)
  expect(new Set(plan.instances.map(i => i.id)).size).toBe(plan.instances.length)
  expect(plan.instances.filter(i => plan.protections.some(p => protectionIntersectsBox(i.proxyMm, p)))).toEqual([])
  for (const i of ribs) {
    expect(i.tileKey).toBe(rockTileKey(i.positionMm))
    expect([...Object.values(i.positionMm), ...Object.values(i.proxyMm)].every(Number.isSafeInteger)).toBe(true)
    expect(i.rotationRad[0]).toBeGreaterThanOrEqual(-55 * ROCK_DEG)
    expect(i.rotationRad[0]).toBeLessThanOrEqual(-5 * ROCK_DEG)
    const shape = ROCK_SHAPE_CONTRACTS[i.archetype]
    expect(shape.rootContacts.length).toBeGreaterThanOrEqual(3)
    for (const root of shape.rootContacts) expect(burial(i, geology, root), i.id).toBeGreaterThan(20)
    expect(burial(i, geology, [0, 0, shape.rearZ])).toBeGreaterThan(0)
    expect(burial(i, geology, [0, 0, shape.frontZ * .75])).toBeLessThan(-75)
  }
}

describe('heightfield screening and growth', () => {
  it('rejects flat and uniformly elevated fields before touching any geological surface', () => {
    const unused = new Proxy({} as GeologyV2, { get() { throw new Error('Unexpected geology access') } })
    for (const elevation of [0, 9500]) {
      const view = filterSceneForAudience(synthetic(() => elevation), 'player').floors[0]
      const out: RockCandidate[] = []
      expect(hasSteepHeightfieldHost(view)).toBe(false)
      expect(hasRockMassHosts(view)).toBe(false)
      collectSlopeRockCandidates(view, unused, out, 1, createRockMassProtectionIndex([]))
      expect(out).toHaveLength(0)
    }
  })

  it('recognizes a diagonal seed on legacy continuous terrain, with the floor as fallback owner', () => {
    const doc = synthetic((x, y) => Math.min(8000, Math.max(0, (38000 - x - y) * .57)))
    delete doc.floors[0].terrainDomain
    doc.terrainAreas = []
    const result = solve(doc)
    expect(hasSteepHeightfieldHost(result.view)).toBe(true)
    expect(hasRockMassHosts(result.view)).toBe(true)
    expect(result.ribs.length).toBeGreaterThan(4)
    for (const i of result.ribs) {
      expect(i.hostId).toBe(doc.floors[0].id)
      expect(i.rotationRad[1]).toBeCloseTo(Math.PI / 4)
    }
    verify(result)
    for (const terrainDomain of ['patches', 'none'] as const) {
      const view = { ...result.view, floor: { ...result.view.floor, terrainDomain } }
      expect(hasSteepHeightfieldHost(view)).toBe(false)
      expect(hasRockMassHosts(view)).toBe(terrainDomain === 'patches')
    }
  })

  it('grows through a 34° shoulder only when it connects to a seed, stopping at local relief below 3 m', () => {
    const slope = (y: number, grade: number) => Math.min(9000, Math.max(0, (19000 - y) * grade))
    expect(hasSteepHeightfieldHost(solve(synthetic((_, y) => slope(y, .67))).view)).toBe(false)
    const shoulder = solve(synthetic((x, y) => slope(y, Math.min(1, Math.max(.67, 1 - (x - 9000) / 22000)))))
    expect(shoulder.ribs.some(i => i.positionMm.x > 40000 && i.rotationRad[0] === -55 * ROCK_DEG)).toBe(true)
    const taper = solve(synthetic((x, y) => Math.min(ridge(x, y), Math.max(2000, 13000 - x * .45))))
    expect(taper.ribs.length).toBeGreaterThan(2)
    expect(taper.ribs.every(i => i.positionMm.x < 26000)).toBe(true)
    expect(solve(synthetic((x, y) => Math.min(3000, ridge(x, y)))).ribs.length).toBeGreaterThan(0)
    expect(solve(synthetic((x, y) => Math.min(2999, ridge(x, y)))).ribs).toHaveLength(0)
  })

  it('respects hidden and private cliff and island owners and the floor audience', () => {
    const doc = synthetic(() => 0)
    const floorId = doc.floors[0].id
    doc.layers = [{ id: 'edit', name: 'edit', order: 0, visible: false, locked: false }]
    doc.escarpments = [{ id: 'ledge', floorId, layerId: 'edit', guideMm: [point(0, 15000), point(64000, 15000)],
      highSide: 'left', visibility: 'public', seed: 0, stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 8000 }] }]
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'gm').floors[0])).toBe(false)
    doc.layers[0].visible = true
    doc.escarpments[0].visibility = 'gm'
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'gm').floors[0])).toBe(true)
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'player').floors[0])).toBe(false)
    doc.escarpments = []
    doc.floors[0].terrainDomain = 'patches'
    doc.terrainAreas[0].groundSupport = { mode: 'floating', shell: 'contour' }
    doc.terrainAreas[0].layerId = 'edit'
    doc.layers[0].visible = false
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'gm').floors[0])).toBe(false)
    doc.layers[0].visible = true
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'gm').floors[0])).toBe(true)
    doc.terrainAreas[0].visibility = 'gm'
    expect(hasRockMassHosts(filterSceneForAudience(doc, 'player').floors[0])).toBe(false)
    const view = solve(synthetic()).view
    expect(hasRockMassHosts({ ...view, floor: { ...view.floor, visibility: 'gm' } })).toBe(false)
  })
})

describe('slope ribs and talus', () => {
  it('embeds two strike-aligned courses in a 45° ridge and coarsens the stations with scale', () => {
    const doc = synthetic()
    const result = solve(doc)
    verify(result)
    expect(result.plan.instances).toEqual(solve(doc).plan.instances)
    expect(result.ribs.length).toBeGreaterThan(16)
    for (const i of result.ribs) {
      expect(i.rotationRad[0]).toBeCloseTo(-45 * ROCK_DEG)
      expect(i.rotationRad[1]).toBeCloseTo(0)
      expect(i.hostId).toBe(doc.terrainAreas[0].id)
    }
    const lower = result.ribs.filter(i => i.positionMm.elevationMm < 4000).map(i => i.positionMm.x).sort((a, b) => a - b)
    expect(lower.length * 2).toBe(result.ribs.length)
    const gaps = lower.slice(1).map((x, j) => x - lower[j]).sort((a, b) => a - b)
    expect(gaps[Math.floor(gaps.length / 2)]).toBeGreaterThanOrEqual(4500)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(7500)
    const candidates = result.candidates()
    expect(result.candidates(2).length).toBeLessThan(candidates.length)
    expect(candidates.every(c => c.priority === (c.archetype === 'talus-boulder' ? 2 : 0))).toBe(true)
    const stones = result.plan.instances.filter(i => i.archetype === 'talus-boulder')
    expect(stones.length).toBeGreaterThan(0)
    expect(stones.length).toBeLessThan(lower.length)
    for (const i of stones) {
      for (const root of ROCK_SHAPE_CONTRACTS[i.archetype].rootContacts) expect(burial(i, result.geology, root)).toBeGreaterThan(0)
    }
  })

  it('faces downhill around an 80° conical spur and buries the backs on a knife-edge ridge', () => {
    const result = solve(synthetic(cone))
    expect(result.ribs).toEqual(solve(synthetic(cone)).ribs)
    expect(result.ribs.length).toBeGreaterThanOrEqual(6)
    verify(result)
    for (const i of result.ribs) {
      const [pitch, yaw] = i.rotationRad
      const dx = i.positionMm.x - 33000, dy = i.positionMm.y - 18000
      expect(Math.abs(pitch / ROCK_DEG + 10)).toBeLessThan(3)
      expect((dx * Math.sin(yaw) + dy * Math.cos(yaw)) / Math.hypot(dx, dy)).toBeGreaterThan(.96)
    }
    const thin = solve(synthetic((_, y) => Math.max(0, (800 - Math.abs(y - 16000)) * 10)))
    expect(thin.ribs.length).toBeGreaterThan(0)
    verify(thin)
    for (const i of thin.ribs) {
      const shape = ROCK_SHAPE_CONTRACTS[i.archetype]
      expect(burial(i, thin.geology, [0, .45 * shape.span[1], shape.rearZ])).toBeGreaterThan(0)
    }
  })

  it('leaves water, graded decks and escarpment-owned ground uncovered', () => {
    const doc = synthetic()
    const { id: floorId } = doc.floors[0]
    doc.terrainAreas[0].townSurface = true
    expect(solve(doc).candidates()).toHaveLength(0)
    doc.terrainAreas[0].townSurface = false
    const water = { ...doc.terrainAreas[0], kind: 'water' as const, material: 'water-stream' as const, elevationMm: -2000 }
    expect(solve({ ...doc, terrainAreas: [water] }).candidates()).toHaveLength(0)
    doc.escarpments = [{ id: 'face', floorId, guideMm: [point(0, 15000), point(64000, 15000)], highSide: 'left',
      visibility: 'public', seed: 87, stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 8000 }] }]
    const result = solve(doc)
    expect(result.plan.instances.some(i => i.hostKind === 'escarpment')).toBe(true)
    expect(result.candidates()).toHaveLength(0)
  })

  it('isolates private caves and roads, and preserves distant tiles on local cuts and terrain edits', () => {
    const doc = synthetic()
    const before = solve(doc)
    const floorId = doc.floors[0].id
    doc.paths = [{ id: 'road', floorId, kind: 'road', centerlineMm: [point(2000, 14000), point(16000, 14000)],
      widthMm: 2000, elevationMm: 4500, material: 'path-gravel', visibility: 'gm' }]
    doc.excavations = [{ id: 'cut', floorId, terrainFloorId: floorId, bottomElevationMm: -200, clearHeightMm: 9000,
      polygonMm: [point(2000, 9000), point(16000, 9000), point(16000, 19000), point(2000, 19000)], visibility: 'gm' }]
    const player = solve(doc)
    expect(player.plan).toEqual(before.plan)
    const gm = solve(doc, 'gm')
    const mismatched: RockCandidate[] = []
    collectSlopeRockCandidates(player.view, gm.geology, mismatched, 1, rockProtectionIndex(player.view, player.scene))
    expect(mismatched).toHaveLength(0)
    expect(gm.ribs.length).toBeLessThan(before.ribs.length)
    expect(gm.plan.protections.some(p => p.kind === 'cave')).toBe(true)
    expect(gm.plan.protections.some(p => p.kind === 'road')).toBe(true)
    verify(gm)
    const far = (r: typeof before) => r.plan.instances.filter(i => i.positionMm.x >= 32000)
    expect(far(before).length).toBeGreaterThan(0)
    expect(far(gm)).toEqual(far(before))
    const trimmed = solve(synthetic((x, y) => x < 10000 ? 0 : ridge(x, y)))
    expect(trimmed.ribs).not.toEqual(before.ribs)
    expect(far(trimmed)).toEqual(far(before))
  })
})

// Project the reported ground hits into each sculpture's local span.
// A rotated proxy can include a point well beyond its crown or rear.
function inSpan(i: RockMassInstanceV3, x: number, y: number, level: number) {
  const p = i.positionMm, [width, depth, height] = i.scaleM
  const span = ROCK_SHAPE_CONTRACTS[i.archetype].span
  return axes(i).every(([a, b, c], j) => Math.abs(a * (x - p.x) + b * (y - p.y) + c * (level - p.elevationMm))
    <= 500 * span[j] * [width, height, depth][j])
}

// Probe the centre and both edges independently of the protection
// polygons, including the GM's private paths. Exercise the actual movement
// query on the public stair treads at both landings and every step.
function checkPaths({ scene, geology, plan }: ReturnType<typeof solve>, candidates: RockCandidate[]) {
  const query = compileSpatialQuery(scene)
  const protectedPaths = new Set(plan.protections.filter(p => p.kind === 'road' || p.kind === 'bridge').map(p => p.sourceId))
  const ids = new Set(candidates.map(c => c.id))
  const rocks = plan.instances.filter(i => ids.has(i.id))
  let treads = 0
  for (const view of scene.floors) for (const path of view.paths) {
    expect(protectedPaths.has(path.id), path.id).toBe(true)
    const ground = (p: PointMm) => geology.groundAt(view.floor.id, p, path.spaceId, path.supportElevationMm)
    for (const span of terrainPathSpans(path, effectiveBridgeDeck(view, path, ground))) {
      const { start, end } = span
      const steps = Math.ceil((end.distanceMm - start.distanceMm) / 250)
      for (let j = 0; j <= steps; j++) {
        const t = j / steps, deck = mix(span.startHeightMm, span.endHeightMm, t)
        for (const side of ['left', 'center', 'right'] as const) {
          const p = mixPoint(start[side], end[side], t)
          const z = path.kind === 'road' ? ground(p) ?? path.elevationMm : deck
          const hit = rocks.find(({ proxyMm: b }) => p.x + 360 >= b.minX && p.x - 360 <= b.maxX
            && p.y + 360 >= b.minY && p.y - 360 <= b.maxY && z + 1800 >= b.minElevationMm && z <= b.maxElevationMm)
          if (hit) throw new Error(hit.id + ' obstructs ' + path.id)
        }
        if (path.kind !== 'stairs' || path.visibility !== 'public') continue
        const p = { ...mixPoint(start.center, end.center, t), elevationMm: deck }
        const feet = query.supportBelow(p, { maxRiseMm: 450, maxDropMm: 450 })
        if (!feet || query.intersectsCapsule({ ...p, elevationMm: feet.pointMm.elevationMm + 450 },
          { radiusMm: 360, heightMm: 1250 })) throw new Error('Blocked tread ' + path.id)
        treads++
      }
    }
  }
  expect(treads).toBeGreaterThan(100)
}

describe.each(['player', 'gm'] as const)('published %s slope hosts', audience => {
  it.each(['canyon-city', 'cliff-fortress'])('dresses exposed spurs on %s and preserves all paths', name => {
    const result = solve(published(name), audience)
    const { ribs, view } = result
    const candidates = result.candidates()
    expect(candidates.length).toBeGreaterThanOrEqual(20)
    expect(candidates.length).toBeLessThanOrEqual(65)
    verify(result)
    expect(ribs.every(i => view.terrainAreas.some(a => a.id === i.hostId && a.kind === 'ground'))).toBe(true)
    checkPaths(result, candidates)
    const region = (x0: number, x1: number, y0: number, y1: number) =>
      ribs.filter(({ positionMm: p }) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
    if (name === 'canyon-city') {
      const west = region(18000, 28000, 34000, 39000), east = region(80000, 87000, 31000, 37000)
      expect(west.length).toBeGreaterThanOrEqual(2)
      expect(east.length).toBeGreaterThanOrEqual(3)
      expect(east.some(i => i.positionMm.elevationMm > 14000)).toBe(true)
      for (const [x, y, z] of [[21235, 36681, 5182], [25340, 35704, 6512], [83571, 34328, 8944], [84224, 33660, 15116]]) {
        expect([...west, ...east].some(i => inSpan(i, x, y, z)), 'Ground hit at ' + x + ',' + y).toBe(true)
      }
    } else {
      const spur = region(9000, 30000, 27000, 46000)
      expect(spur.filter(i => i.rotationRad[0] > -15 * ROCK_DEG).length).toBeGreaterThan(10)
      expect(spur.some(i => i.positionMm.x < 13000)).toBe(true)
      expect(spur.some(i => i.positionMm.x > 26000)).toBe(true)
      expect(ribs.some(i => i.positionMm.x > 33000 || i.positionMm.y > 51000)).toBe(false)
    }
  })

  it.each(['atlantis', 'sky-island'])('skips submerged and gentle relief on every floor of %s', name => {
    const scene = prepareSpatialScene(filterSceneForAudience(published(name), audience))
    for (const view of scene.floors) {
      expect(hasSteepHeightfieldHost(view)).toBe(false)
      expect(compileRockMassPlan(view, scene).instances.filter(i => i.hostKind === 'heightfield')).toEqual([])
    }
  })
})
