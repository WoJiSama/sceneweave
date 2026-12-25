import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createEscarpmentProfile, filterSceneForAudience, parseWorldBlueprint, polygonAreaMm2,
  projectFluidCenterlineSegmentMm, WorldStore,
  type EscarpmentV2, type PointMm, type WallV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { advance, fluidRing } from './fluid-geometry.js'
import { compileGeology } from './geology.js'
import { compileRockMassPlan, compileRockMassPlanSteps } from './rock-mass.js'
import { finishTerrain } from './steps.js'
import { compileRockMassProtection, createRockMassProtectionIndex, protectionIntersectsBox } from './rock-mass-protection.js'
import type { RockMassInstanceV3, RockMassPlanV3 } from './rock-mass-types.js'
import { ROCK_SHAPE_CONTRACTS, rockPhysicalSizeMm } from './rock-shape-contract.js'
import { compileSpatialQuery, prepareSpatialScene } from './spatial-query.js'
import { resolveWalkArrival } from './walk-arrival.js'

const point = (x: number, y: number) => ({ x, y })
const rectangle = (x: number, y: number, width: number, height: number) => [
  point(x, y), point(x + width, y), point(x + width, y + height), point(x, y + height),
]

function seededWorld(height = 18_000, length = 56_000) {
  const doc = createBlankWorld({ widthMm: length + 8000, heightMm: 42_000 })
  const floorId = doc.floors[0].id
  const cliff: EscarpmentV2 = {
    id: 'ridge', floorId, guideMm: [point(4000, 20_000), point(length + 4000, 20_000)],
    visibility: 'public', highSide: 'left', seed: 4127,
    stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: height }],
  }
  doc.escarpments = [cliff]
  return { doc, floorId }
}

function wall(floorId: string): WallV2 {
  return { id: 'wall', floorId, startMm: point(12000, 12000), endMm: point(12000, 20000), thicknessMm: 180,
    heightMm: 3200, elevationMm: 0, style: 'ruins-stone', roomIds: [], blocksSight: true, blocksMovement: true,
    openings: [
      { id: 'door', wallId: 'wall', kind: 'door', centerOffsetMm: 4000, widthMm: 1400, sillMm: 0, heightMm: 2200,
        state: 'closed', locked: false, secret: false, revealed: true },
      { id: 'window', wallId: 'wall', kind: 'window', centerOffsetMm: 6800, widthMm: 1100, sillMm: 1300, heightMm: 900,
        state: 'closed', locked: false, secret: false, revealed: true },
    ] }
}

function playerPlan(doc: WorldDocumentV2) {
  const scene = filterSceneForAudience(doc, 'player')
  return compileRockMassPlan(scene.floors[0], scene)
}

function physicalSize(i: RockMassInstanceV3) {
  const [w, d, h] = i.scaleM
  return rockPhysicalSizeMm(i.archetype, [w * 1000, d * 1000, h * 1000])
}

function assertClear(plan: RockMassPlanV3) {
  const { instances, protections } = plan
  expect(instances.length).toBeLessThanOrEqual(480)
  const index = createRockMassProtectionIndex(protections)
  expect(new Set(instances.map(i => i.id)).size).toBe(instances.length)
  expect(instances.filter(i => index.intersects(i.proxyMm))).toEqual([])
  expect(instances.filter(i => protections.some(p => protectionIntersectsBox(i.proxyMm, p)))).toEqual([])
  for (const i of instances) {
    const { x, y, elevationMm } = i.positionMm
    expect([x, y, elevationMm, ...Object.values(i.proxyMm)].every(Number.isInteger)).toBe(true)
    expect(i.tileKey).toBe(Math.floor(x / 16000) + ':' + Math.floor(y / 16000))
    expect(i.role === 'detail').toBe(Math.max(...i.scaleM) < 1)
    expect(Math.abs(i.rotationRad[2]) * 180 / Math.PI).toBeGreaterThanOrEqual(2)
    expect(Math.abs(i.rotationRad[2]) * 180 / Math.PI).toBeLessThanOrEqual(7)
    if (i.hostKind === 'escarpment' && i.archetype === 'fault-ledge') {
      const [w, , h] = physicalSize(i)
      expect(h / w).toBeGreaterThanOrEqual(.30)
    }
  }
}

// Independent forward transform for measuring a rotated footprint against
// an oblique plane, and for probing actual interior sculpture contacts.
function worldPoint(i: RockMassInstanceV3, x: number, y: number, z: number) {
  const [pitch, yaw, roll] = i.rotationRad
  const [w, d, h] = i.scaleM
  const u = x * w * Math.cos(roll) - y * h * Math.sin(roll)
  const v = x * w * Math.sin(roll) + y * h * Math.cos(roll)
  const out = v * Math.sin(pitch) + z * d * Math.cos(pitch)
  return {
    x: i.positionMm.x + 1000 * (u * Math.cos(yaw) + out * Math.sin(yaw)),
    y: i.positionMm.y + 1000 * (out * Math.cos(yaw) - u * Math.sin(yaw)),
    elevationMm: i.positionMm.elevationMm + 1000 * (v * Math.cos(pitch) - z * d * Math.sin(pitch)),
  }
}

function checkRoots(i: RockMassInstanceV3, geology: ReturnType<typeof compileGeology>) {
  const contacts = ROCK_SHAPE_CONTRACTS[i.archetype].rootContacts.filter(([x, y, z]) => {
    const p = worldPoint(i, x, y, z)
    return geology.terrainIntervalsAt(i.floorId, p, 'excavated').some(s =>
      s.bottomElevationMm < p.elevationMm && s.topElevationMm > p.elevationMm)
  })
  expect(contacts.some(([x]) => x < 0) && contacts.some(([x]) => x > 0), i.id).toBe(true)
}

// Invert YXZ at the sample. Testing only the axis-aligned proxy lets tilted
// corners fill gaps that are actually outside the physical slab dimensions.
function covers(i: RockMassInstanceV3, p: PointMm, z: number) {
  const b = i.proxyMm
  if (p.x < b.minX || p.x > b.maxX || p.y < b.minY || p.y > b.maxY || z < b.minElevationMm || z > b.maxElevationMm) return false
  const x = p.x - i.positionMm.x, y = p.y - i.positionMm.y, h = z - i.positionMm.elevationMm
  const [pitch, yaw, roll] = i.rotationRad, [width, depth, height] = i.scaleM
  const u = x * Math.cos(yaw) - y * Math.sin(yaw), v = x * Math.sin(yaw) + y * Math.cos(yaw)
  const rise = h * Math.cos(pitch) + v * Math.sin(pitch)
  return Math.abs(u * Math.cos(roll) + rise * Math.sin(roll)) <= 500 * width
    && Math.abs(rise * Math.cos(roll) - u * Math.sin(roll)) <= 500 * height
    && Math.abs(v * Math.cos(pitch) - h * Math.sin(pitch)) <= 500 * depth
}

const wallBlock = (i: RockMassInstanceV3) => i.archetype === 'sedimentary-pillar' || i.archetype === 'fissured-block'

describe('audience-scoped rock protection', () => {
  it('publishes only a complete rock plan after a cancelled or overlapping build', () => {
    const { doc } = seededWorld()
    const scene = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
    const start = () => compileRockMassPlanSteps(scene.floors[0], scene)
    const cancelled = start()
    for (let i = 0; i < 5; i++) expect(cancelled.next().done).toBe(false)
    cancelled.return(undefined as never)
    const pending = start()
    expect(pending.next().done).toBe(false)
    const ready = finishTerrain(start())
    expect(ready.instances.length).toBeGreaterThan(0)
    expect(ready).toEqual(playerPlan(doc))
    expect(finishTerrain(pending)).toBe(ready)
    expect(compileRockMassPlan(scene.floors[0], scene)).toBe(ready)
  })

  it('exits before preparing protections when the floor has no eligible host', () => {
    const { doc, floorId } = seededWorld()
    doc.escarpments = []
    doc.walls = [wall(floorId)]
    expect(playerPlan(doc)).toEqual({ floorId, audience: 'player', protections: [], instances: [], rejectedCount: 0 })
  })

  it('projects only the portion of an oblique obstacle crossing the rail and retains the padded edges', () => {
    const index = createRockMassProtectionIndex([{ kind: 'road', sourceId: 'road',
      polygonMm: [point(1000, -4000), point(9000, 4000)],
      boxMm: { minX: 570, minY: -4430, maxX: 9430, maxY: 4430, minElevationMm: 2000, maxElevationMm: 4200 } }])
    expect(index.projectedCuts(point(0, 0), point(1, 0), 10000, 500, 0, 5000)).toEqual([
      { left: 3640, right: 6360, low: 2000, high: 4200 },
    ])
    expect(index.projectedCuts(point(0, 0), point(1, 0), 10000, 500, 5000, 6000)).toEqual([])
  })

  it('protects the full cave, door and window approaches, decorations, roads, waterfall, masks and arrivals in 3D', () => {
    const { doc, floorId } = seededWorld()
    doc.walls = [wall(floorId)]
    doc.excavations = [{ id: 'arch', floorId, terrainFloorId: floorId, polygonMm: rectangle(21000, 18000, 6000, 4000),
      bottomElevationMm: 3000, clearHeightMm: 3500, ceiling: { kind: 'arch', riseMm: 1400, axisDeg: 90 }, visibility: 'public' }]
    doc.floors.push({ ...doc.floors[0], id: 'upper', elevationMm: 2800, index: 1, terrainDomain: 'none' })
    doc.props = [{ id: 'bracket', floorId: 'upper', name: 'Cantilever', category: 'generic', positionMm: point(18000, 16000),
      elevationMm: 2800, rotationDeg: 45, sizeMm: { width: 5200, depth: 900, height: 400 }, visibility: 'public',
      layer: 'object', isDecoration: true }]
    doc.paths = [{ id: 'road', floorId, kind: 'road', centerlineMm: [point(2000, 6000), point(12000, 6000), point(12000, 11000)],
      widthMm: 1800, elevationMm: 0, material: 'path-gravel', visibility: 'public' },
    { id: 'steps', floorId: 'upper', kind: 'stairs', centerlineMm: [point(35000, 15000), point(47000, 15000)],
      widthMm: 2000, elevationMm: 2800, fromElevationMm: 2800, toElevationMm: 8800, material: 'stone-floor', visibility: 'public' }]
    doc.privacyMasks = [{ id: 'mask', floorId, polygonMm: rectangle(32000, 2000, 4000, 4000), bottomElevationMm: 0,
      topElevationMm: 18000, preservePublicRooms: false }]
    doc.cameraViewpoints = [{ id: 'arrival', floorId, name: 'arrival', positionMm: { ...point(6000, 6000), elevationMm: 1800 },
      targetMm: { ...point(10000, 6000), elevationMm: 1200 }, verticalFovDeg: 55, composition: 'single', roofMode: 'exterior',
      visibility: 'public', arrivalFeetMm: { ...point(6000, 6000), elevationMm: 0 } }]
    const scene = filterSceneForAudience(doc, 'player')
    const view = scene.floors[0]
    view.spills = [{ sourceAreaId: 'fall', sourceFloorId: floorId, edgeMm: [point(25000, 18000), point(29000, 18000)],
      sourceElevationMm: 12000, landingElevationMm: 2000, landingKind: 'ground', landingOffsetMm: point(0, 6000) }]
    const protections = compileRockMassProtection(view, scene)
    expect(protections.some(p => p.kind === 'island-clearance')).toBe(false)
    const covers = (id: string, x: number, y: number, z: number) => createRockMassProtectionIndex(
      protections.filter(v => v.sourceId === id)).intersects({ minX: x - 10, minY: y - 10, maxX: x + 10, maxY: y + 10,
      minElevationMm: z - 10, maxElevationMm: z + 10 })
    expect(covers('arch', 24000, 20000, 7700)).toBe(true)
    expect(covers('arch', 24000, 23000, 5200)).toBe(true)
    expect(covers('arch', 24000, 20000, 8800)).toBe(false)
    expect(covers('door', 13500, 16000, 1950)).toBe(true)
    expect(covers('window', 12900, 18800, 1800)).toBe(true)
    expect(covers('window', 12900, 18800, 300)).toBe(false)
    expect(covers('bracket', 18000, 16000, 2900)).toBe(true)
    expect(covers('bracket', 18000, 16000, 3400)).toBe(false)
    const rotated = protections.find(v => v.sourceId === 'bracket')!.boxMm
    expect(covers('bracket', rotated.minX + 80, 16000, 2900)).toBe(false)
    expect(covers('road', 11200, 8900, 2100)).toBe(true)
    expect(covers('road', 5700, 6000, 1800)).toBe(true)
    expect(covers('steps', 35300, 15000, 8900)).toBe(false)
    expect(covers('steps', 46300, 15000, 9800)).toBe(true)
    expect(covers('fall', 25100, 18000, 12000)).toBe(true)
    expect(covers('fall', 25100, 21000, 9500)).toBe(true)
    expect(covers('fall', 28900, 25000, 2000)).toBe(true)
    expect(covers('fall', 25100, 21000, 2000)).toBe(false)
    const maskId = scene.privacyVolumes[0].id
    expect(covers(maskId, 31700, 4000, 18200)).toBe(true)
    expect(covers(maskId, 31700, 4000, 19000)).toBe(false)
    expect(protections.filter(p => p.kind === 'mask')).toHaveLength(1)
    expect(covers('arrival', 7950, 6000, 2000)).toBe(true)
    assertClear(compileRockMassPlan(view, scene))
  })

  it('leaves exactly the same public rock when private cuts and an unrevealed door are deleted', () => {
    const { doc, floorId } = seededWorld()
    const w = wall(floorId)
    w.startMm = point(20000, 24000)
    w.endMm = point(28000, 24000)
    w.openings = [{ ...w.openings[0], secret: true, revealed: false }]
    doc.walls = [w]
    doc.excavations = [{ id: 'secret', floorId, terrainFloorId: floorId, polygonMm: rectangle(20000, 16000, 8000, 8500),
      bottomElevationMm: 0, clearHeightMm: 16000, visibility: 'gm' }]
    const player = filterSceneForAudience(doc, 'player'), gm = filterSceneForAudience(doc, 'gm')
    const plan = compileRockMassPlan(player.floors[0], player)
    const gmPlan = compileRockMassPlan(gm.floors[0], gm)
    expect(gmPlan.instances).not.toEqual(plan.instances)
    expect(gmPlan.protections.some(v => v.sourceId === 'secret')).toBe(true)
    expect(plan.protections.some(v => ['door', 'secret'].includes(v.sourceId))).toBe(false)
    expect(compileRockMassPlan(player.floors[0], gm).instances).toEqual(plan.instances)
    expect(compileRockMassProtection(player.floors[0], gm)).toEqual(plan.protections)
    doc.excavations = []
    w.openings = []
    expect(playerPlan(doc).instances).toEqual(plan.instances)
  })
})

describe('interlocking cliff courses', () => {
  it('seats both rear flanks and bounds every tilted corner at oblique terminals on either high side', () => {
    for (const highSide of ['left', 'right'] as const) {
      const { doc } = seededWorld()
      const cliff = doc.escarpments![0]
      cliff.guideMm = [point(4000, 10000), point(60000, 29000)]
      cliff.highSide = highSide
      const scene = filterSceneForAudience(doc, 'player'), geology = compileGeology(scene)
      const rocks = compileRockMassPlan(scene.floors[0], scene).instances.filter(i => i.hostKind === 'escarpment')
      const length = Math.hypot(56000, 19000)
      expect(rocks.filter(i => i.archetype === 'fault-ledge').length).toBeGreaterThan(5)
      for (const i of rocks) {
        checkRoots(i, geology)
        const [, d, h] = physicalSize(i)
        const allowance = Math.min(1000, .45 * Math.min(d, h))
        for (const x of [-.5, .5]) for (const y of [-.5, .5]) for (const z of [-.5, .5]) {
          const q = worldPoint(i, x, y, z)
          const s = ((q.x - 4000) * 56000 + (q.y - 10000) * 19000) / length
          expect(Math.max(-s, s - length), i.id).toBeLessThanOrEqual(allowance)
        }
      }
    }
  })

  it('breaks at a sharp corner and wraps across a closed guide seam without inventing a cap', () => {
    const { doc } = seededWorld(18000, 72000)
    const c = doc.escarpments![0]
    c.guideMm = [point(4000, 14000), point(36000, 14000), point(36000, 36000)]
    const corner = playerPlan(doc).instances.filter(i => i.hostKind === 'escarpment')
    expect(corner.some(i => i.positionMm.y > 24000)).toBe(true)
    expect(corner.some(i => i.positionMm.x < 20000)).toBe(true)
    for (const i of corner) {
      if (Math.abs(Math.sin(i.rotationRad[1])) < .5) expect(i.proxyMm.maxX).toBeLessThanOrEqual(37000)
      else expect(i.proxyMm.minY).toBeGreaterThanOrEqual(13000)
    }
    c.closed = true
    c.guideMm = [point(37000, 9000), ...rectangle(12000, 9000, 50000, 24000).slice(1), point(12000, 9000)]
    const closed = playerPlan(doc)
    expect(closed.instances.some(i => wallBlock(i) && i.positionMm.y < 12000 &&
      i.proxyMm.minX < 35500 && i.proxyMm.maxX > 38500)).toBe(true)
    assertClear(closed)
  })

  it('frames only public unframed exterior cuts and keeps the full arch envelope clear', () => {
    const { doc, floorId } = seededWorld(32000)
    const cut = { id: 'portal', floorId, terrainFloorId: floorId, visibility: 'public' as const,
      bottomElevationMm: 2400, clearHeightMm: 7400, ceiling: { kind: 'arch' as const, axisDeg: 90, riseMm: 2200 },
      polygonMm: rectangle(20000, 8000, 16000, 17000) }
    doc.excavations = [cut]
    const mouths = (plan: RockMassPlanV3) => plan.instances.filter(i => i.id.includes(':mouth:'))
    const open = playerPlan(doc)
    const brows = mouths(open).sort((a, b) => a.positionMm.x - b.positionMm.x)
    expect(brows).toHaveLength(2)
    expect(brows[0].proxyMm.maxX).toBeLessThan(brows[1].proxyMm.minX)
    expect(brows[0].scaleM).not.toEqual(brows[1].scaleM)
    expect(brows.every(i => i.archetype === 'overhang-brow' && i.proxyMm.minElevationMm > 12350)).toBe(true)
    expect(open.protections.find(v => v.sourceId === cut.id)?.boxMm).toEqual({
      minX: 18650, maxX: 37350, minY: 6650, maxY: 26350, minElevationMm: 2100, maxElevationMm: 12350,
    })
    assertClear(open)
    doc.excavations = [{ ...cut, entranceFrame: 'none' }]
    expect(playerPlan(doc)).toEqual(open)
    for (const entranceFrame of ['masonry', 'rock', 'timber'] as const) {
      doc.excavations = [{ ...cut, entranceFrame }]
      expect(mouths(playerPlan(doc))).toEqual([])
    }
    doc.excavations = [{ ...cut, polygonMm: rectangle(20000, 8000, 16000, 10500) }]
    expect(mouths(playerPlan(doc))).toEqual([])
    doc.excavations = [{ ...cut, visibility: 'gm' }]
    const gm = filterSceneForAudience(doc, 'gm')
    expect(mouths(compileRockMassPlan(gm.floors[0], gm))).toEqual([])
    const hidden = playerPlan(doc)
    doc.excavations = []
    expect(playerPlan(doc)).toEqual(hidden)
  })

  it.each([
    [6500, 1, 2800, 4000], [14000, 2, 4000, 6200], [40000, 3, 6200, 8200],
  ])('scales the joints and overlaps every course on a %i mm cliff', (height, tiers, min, max) => {
    const plan = playerPlan(seededWorld(height).doc)
    const wall = plan.instances.filter(wallBlock)
    const courses = Array.from({ length: tiers }, (_, j) => wall
      .filter(i => Math.floor(i.positionMm.elevationMm * tiers / height) === j)
      .sort((a, b) => a.positionMm.x - b.positionMm.x))
    for (const [j, row] of courses.entries()) {
      expect(row.length).toBeGreaterThan(6)
      const gaps = row.slice(1).map((r, n) => r.positionMm.x - row[n].positionMm.x)
      const step = gaps.toSorted((a, b) => a - b)[Math.floor(gaps.length / 2)]
      expect(step).toBeGreaterThanOrEqual(min)
      expect(step).toBeLessThanOrEqual(max)
      for (const [n, i] of row.entries()) {
        const [w, d, h] = i.scaleM
        expect(w).toBeGreaterThan(d)
        expect(w * 1000).toBeGreaterThanOrEqual(step * 1.45)
        expect(h * 1000).toBeGreaterThan(height / tiers * 1.22)
        expect(h * 1000).toBeLessThan(height / tiers * 1.38)
        if (n) {
          expect(gaps[n - 1]).toBeLessThan(1000 * Math.min(w, row[n - 1].scaleM[0]))
          expect(row[n - 1].archetype).not.toBe(i.archetype)
        }
        if (j && n < row.length - 1) {
          const stagger = Math.abs(i.positionMm.x - courses[j - 1][n].positionMm.x)
          expect(stagger / step).toBeGreaterThan(.36)
          expect(stagger / step).toBeLessThan(.6)
        }
      }
    }
    for (let x = 4250; x < 60000; x += 500) for (let z = 250; z < height; z += 500) {
      if (!wall.some(i => covers(i, point(x, 20250), z))) throw new Error(`Exposed face at ${x},${z} mm`)
    }
    assertClear(plan)
  })

  it('keeps whole bays as thin cladding between a rear cavity and a front bridge', () => {
    const { doc, floorId } = seededWorld(40000)
    const lower = (plan: RockMassPlanV3) => plan.instances.filter(i => wallBlock(i) && i.positionMm.elevationMm < 12000)
    const full = lower(playerPlan(doc))
    doc.excavations = [{ id: 'rear', floorId, terrainFloorId: floorId, polygonMm: rectangle(4500, 11000, 55000, 6500),
      bottomElevationMm: 0, clearHeightMm: 40000, visibility: 'public' }]
    doc.floors.push({ ...doc.floors[0], id: 'walk', terrainDomain: 'none', elevationMm: 5000, index: 1 })
    doc.paths = [{ id: 'walkway', floorId: 'walk', kind: 'bridge', centerlineMm: [point(6500, 23000), point(57000, 23000)],
      widthMm: 2000, elevationMm: 5000, fromElevationMm: 5000, toElevationMm: 5000, material: 'stone-floor', visibility: 'public' }]
    const plan = playerPlan(doc)
    const fitted = lower(plan)
    expect(fitted).toHaveLength(full.length)
    for (const i of full) {
      const slab = fitted.find(r => r.id === i.id)!
      const [w, d, h] = slab.scaleM
      expect(d).toBeGreaterThanOrEqual(1.2)
      expect(d).toBeLessThanOrEqual(2.6)
      expect(w).toBeGreaterThanOrEqual(i.scaleM[0] * .85)
      expect(h).toBeGreaterThanOrEqual(i.scaleM[2] * .85)
      expect(slab.proxyMm.minY).toBeGreaterThan(18850)
      expect(slab.proxyMm.maxY).toBeLessThan(21570)
    }
    assertClear(plan)
  })

  it('wraps both jambs of a gate and both sides of a horizontal gallery', () => {
    const { doc, floorId } = seededWorld(40000)
    doc.excavations = [
      { id: 'gate', floorId, terrainFloorId: floorId, polygonMm: rectangle(27300, 14000, 1200, 10000),
        bottomElevationMm: 0, clearHeightMm: 17500, visibility: 'public' },
      { id: 'gallery', floorId, terrainFloorId: floorId, polygonMm: rectangle(5000, 14000, 50000, 10000),
        bottomElevationMm: 18500, clearHeightMm: 2300, visibility: 'public' },
    ]
    const plan = playerPlan(doc)
    const panels = plan.instances.filter(i => wallBlock(i) && i.scaleM[1] <= 2.4)
    for (const [x, z] of [[24500, 8000], [31500, 8000], [14000, 17500], [14000, 22000]]) {
      expect(panels.some(i => covers(i, point(x, 20000), z))).toBe(true)
    }
    assertClear(plan)
  })

  it('coarsens an oversized primary run before spending any cap on scree', () => {
    const length = 960000
    const plan = playerPlan(seededWorld(40000, length).doc)
    expect(plan.instances).toHaveLength(480)
    expect(plan.instances.some(i => i.hostKind === 'talus')).toBe(false)
    const wall = plan.instances.filter(wallBlock)
    const shoulders = plan.instances.filter(i => i.archetype === 'weathered-shoulder')
    expect(wall.length).toBe(shoulders.length * 3)
    for (let x = 4250; x < length + 4000; x += 1000) {
      for (const z of [6000, 20000, 34000]) {
        if (!wall.some(i => covers(i, point(x, 20250), z))) throw new Error(`Budget gap at ${x},${z} mm`)
      }
    }
    assertClear(plan)
  })
})

describe('deterministic rock structure', () => {
  it('holds the shared cap and every remote tile fixed across a local mask on a cliff and slope floor', () => {
    const { doc, floorId } = seededWorld(40000, 140000)
    const cols = 75, rows = 22
    doc.floors[0].heightfield = { cols, rows, originMm: point(0, 0), cellSizeMm: 2000,
      rleMm: [cols * 3, 12000, cols, 6000, cols * (rows - 4), 0] }
    const store = new WorldStore(doc)
    const before = playerPlan(store.getSnapshot())
    expect(before.instances).toHaveLength(480)
    expect(new Set(before.instances.map(i => i.hostKind))).toEqual(new Set(['escarpment', 'talus', 'heightfield']))
    expect(store.addPrivacyMask({ floorId, polygonMm: rectangle(6000, 15000, 8000, 12000),
      bottomElevationMm: 0, topElevationMm: 45000, preservePublicRooms: false })).toBeTruthy()
    const masked = playerPlan(store.getSnapshot())
    expect(masked.instances.length).toBeLessThan(480)
    const remote = (p: RockMassPlanV3) => p.instances.filter(i => i.positionMm.x >= 32000)
    expect(remote(masked)).toEqual(remote(before))
    assertClear(masked)
    expect(store.undo()).toBe(true)
    expect(playerPlan(store.getSnapshot())).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(playerPlan(store.getSnapshot())).toEqual(masked)
  })

  it.each([[18000, 56000], [40000, 140000]])('retains remote tiles on a %i × %i mm cliff and reproduces every instance on undo', (h, length) => {
    const { doc, floorId } = seededWorld(h, length)
    const store = new WorldStore(doc)
    const before = playerPlan(store.getSnapshot())
    expect(before.instances.length).toBeGreaterThan(50)
    if (length === 140000) expect(before.instances).toHaveLength(480)
    const cut = { id: 'public', floorId, terrainFloorId: floorId, polygonMm: rectangle(9000, 15000, 7000, 11000),
      bottomElevationMm: 0, clearHeightMm: 18000, visibility: 'public' as const }
    expect(store.addExcavation(cut)).toBe(cut.id)
    const changed = playerPlan(store.getSnapshot())
    const far = (plan: RockMassPlanV3) => plan.instances.filter(i => i.positionMm.x >= 32000)
    expect(changed.instances.length).toBeLessThan(before.instances.length)
    expect(far(changed)).toEqual(far(before))
    assertClear(changed)
    expect(store.undo()).toBe(true)
    expect(playerPlan(store.getSnapshot())).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(playerPlan(store.getSnapshot())).toEqual(changed)
  })

  it('uses the final tilted box for rays, head clearance and capsule sweeps, excluding surface debris', () => {
    const { doc } = seededWorld()
    const scene = filterSceneForAudience(doc, 'gm')
    const plan = compileRockMassPlan(scene.floors[0], scene)
    const query = compileSpatialQuery(scene)
    const bodies = plan.instances.filter(i => i.role === 'structural')
    const rock = bodies.filter(i => i.proxyMm.minElevationMm > 2500).sort((a, b) => b.proxyMm.maxY - a.proxyMm.maxY)[0]
    const { proxyMm: box, positionMm: p } = rock
    const front = { ...p, y: box.maxY + 1000 }
    for (const purpose of ['movement', 'sight', 'light', 'pick'] as const) {
      const hit = query.traceSegment(front, p, purpose)
      expect(hit).toMatchObject({ kind: 'rock', entityId: rock.id, floorId: rock.floorId })
      expect(hit?.pointMm.y).toBeCloseTo(box.maxY)
      expect(query.traceSegment(front, p, purpose, { excludeEntityId: rock.id })?.entityId).not.toBe(rock.id)
    }
    const capsule = { radiusMm: 280, heightMm: 1700 }
    expect(query.intersectsCapsule(p, capsule)).toBe(true)
    expect(query.mediumAt(p)).toBe('solid')
    expect(query.solidIntervalsAt(p).some(s => s.entityId === rock.id)).toBe(true)
    const sweep = query.sweepCapsule(front, p, capsule)
    expect(sweep?.entityId).toBe(rock.id)
    expect(sweep?.pointMm.y).toBeCloseTo(box.maxY + 280)
    const below = { x: p.x, y: box.maxY - 50, elevationMm: box.minElevationMm - capsule.heightMm - 300 }
    expect(query.ceilingAbove(below)?.entityId).toBe(rock.id)
    expect(query.intersectsCapsule(below, capsule)).toBe(false)
    const rising = { ...below, elevationMm: below.elevationMm + 600 }
    expect(query.sweepCapsule(below, rising, capsule)?.entityId).toBe(rock.id)
    expect(query.intersectsCapsule(rising, capsule)).toBe(true)
    expect(query.intersectsCapsule({ ...below, elevationMm: box.maxElevationMm + 5 }, capsule)).toBe(false)
    const scree = plan.instances.find(i => i.role === 'detail')!
    expect(query.solidIntervalsAt(scree.positionMm).some(i => i.entityId === scree.id)).toBe(false)
    assertClear(plan)
  })

  it('varies the geological field across seeds while preserving one dip direction per ridge', () => {
    const { doc } = seededWorld()
    const layouts = new Set<string>()
    for (let seed = 0; seed < 32; seed++) {
      doc.escarpments![0].seed = seed
      const first = playerPlan(doc)
      const signature = (plan: RockMassPlanV3) => JSON.stringify(plan.instances)
      expect(signature(playerPlan(doc))).toBe(signature(first))
      layouts.add(signature(first))
      expect(new Set(first.instances.map(i => Math.sign(i.rotationRad[2]))).size).toBe(1)
      expect(new Set(first.instances.map(i => i.lithology)).size).toBe(1)
    }
    expect(layouts.size).toBe(32)
    delete doc.escarpments![0].seed
    expect(playerPlan(doc).instances).toHaveLength(0)
  })

  it('uses one merged coastline and leaves a through-shaft open across paint boundaries', () => {
    const { doc, floorId } = seededWorld()
    doc.escarpments = []
    doc.floors[0].terrainDomain = 'patches'
    doc.floors[0].elevationMm = 22000
    doc.terrainAreas = [
      rectangle(3000, 3000, 34000, 12500), rectangle(3000, 21500, 34000, 12500),
      rectangle(3000, 15500, 13000, 6000), rectangle(24000, 15500, 13000, 6000),
    ].map((polygonMm, i) => ({
      id: 'piece' + i, floorId, polygonMm, priority: 1, visibility: 'public', kind: 'ground', material: 'ground-rock',
      elevationMm: 22000, groundSupport: { mode: 'floating', depthMm: 17000, seed: 831, shell: 'contour' },
    }))
    const plan = playerPlan(doc)
    expect(plan.instances.length).toBeGreaterThan(30)
    expect(new Set(plan.instances.map(i => i.hostId)).size).toBe(1)
    expect(plan.protections.some(p => p.kind === 'island-clearance')).toBe(true)
    expect(plan.instances.some(({ proxyMm: b }) => b.maxX > 16000 && b.minX < 24000 && b.maxY > 15500 && b.minY < 21500)).toBe(false)
    assertClear(plan)
  })

  it('drops an overlapping collar under a coastal road while keeping its lip beyond the coast', () => {
    const { doc, floorId } = seededWorld()
    doc.escarpments = []
    doc.floors[0].terrainDomain = 'patches'
    doc.floors[0].elevationMm = 22000
    doc.terrainAreas = [{ id: 'isle', floorId, kind: 'ground', material: 'ground-rock', elevationMm: 22000,
      priority: 1, visibility: 'public', polygonMm: rectangle(5000, 6000, 48000, 30000),
      groundSupport: { mode: 'floating', depthMm: 16000, shell: 'contour', seed: 72 } }]
    const bare = playerPlan(doc)
    doc.paths = [{ id: 'coast', floorId, kind: 'road', centerlineMm: [point(8000, 7600), point(50000, 7600)],
      widthMm: 2200, elevationMm: 22000, material: 'path-gravel', visibility: 'public' }]
    const plan = playerPlan(doc)
    const collar = bare.instances.filter(i => i.positionMm.x > 10000 && i.positionMm.x < 48000
      && i.proxyMm.minY < 6000 && i.proxyMm.maxElevationMm === 21940)
    expect(collar.length).toBeGreaterThanOrEqual(7)
    for (const original of collar) {
      const slab = plan.instances.find(i => i.id === original.id)!
      const drop = original.proxyMm.maxElevationMm - slab.proxyMm.maxElevationMm
      expect(drop).toBeGreaterThanOrEqual(750)
      expect(drop).toBeLessThanOrEqual(1150)
      expect(slab.scaleM).toEqual(original.scaleM)
      expect(slab.proxyMm.minY).toBeLessThan(5700)
    }
    assertClear(plan)
  })

  it('honours lower glass, fog and depth limits, excluding legacy, grounded and flat supports', () => {
    const { doc, floorId } = seededWorld()
    doc.escarpments = []
    const sky = 'sky'
    doc.floors.push({ ...doc.floors[0], id: sky, terrainDomain: 'patches', index: 1, elevationMm: 22000 })
    doc.terrainAreas.push({ id: 'island', floorId: sky, kind: 'ground', material: 'ground-rock', elevationMm: 22000,
      priority: 1, visibility: 'public', polygonMm: rectangle(8000, 8000, 40000, 22000),
      groundSupport: { mode: 'floating', depthMm: 9000, shell: 'contour', seed: 91, profile: 'rugged' } })
    doc.enclosures = [{ id: 'glass', floorId, centerMm: point(10000, 19000), baseElevationMm: 500,
      shape: { kind: 'dome', radiusMm: 3900, heightMm: 19500 }, rotationDeg: 0, sealMedium: true, frame: 'minimal', visibility: 'public' }]
    doc.environment.sky = { lowClouds: [{ baseElevationMm: 11500, thicknessMm: 2500 }] }
    const compile = () => {
      const scene = filterSceneForAudience(doc, 'gm')
      return compileRockMassPlan(scene.floors[1], scene)
    }
    const plan = compile()
    expect(plan.instances.length).toBeGreaterThan(25)
    expect(plan.instances.every(i => i.proxyMm.minElevationMm > 14000 && i.proxyMm.maxElevationMm <= 22000)).toBe(true)
    expect(plan.protections.some(p => p.sourceId === 'glass')).toBe(true)
    expect(plan.protections.some(p => p.kind === 'island-clearance')).toBe(true)
    assertClear(plan)
    for (const support of [{ mode: 'grounded' }, { mode: 'flat' }, { mode: 'floating', shell: 'legacy' }] as const) {
      doc.terrainAreas.at(-1)!.groundSupport = support
      expect(compile().instances).toHaveLength(0)
    }
  })

  it('reserves headroom for an off-centre summit beneath a broad keel', () => {
    const { doc } = seededWorld()
    doc.escarpments = []
    doc.floors.push({ ...doc.floors[0], id: 'sky', terrainDomain: 'patches', index: 1, elevationMm: 22000 })
    doc.terrainAreas = [{ id: 'island', floorId: 'sky', kind: 'ground', material: 'ground-rock', elevationMm: 22000,
      priority: 1, visibility: 'public', polygonMm: rectangle(6000, 3000, 52000, 36000),
      groundSupport: { mode: 'floating', depthMm: 18000, shell: 'contour', seed: 831 } }]
    const summit = 10 * 33 + 17
    doc.floors[0].heightfield = { cols: 33, rows: 22, originMm: point(0, 0), cellSizeMm: 2000,
      rleMm: [summit, 0, 1, 10000, 33 * 22 - summit - 1, 0] }
    const scene = filterSceneForAudience(doc, 'player')
    const plan = compileRockMassPlan(scene.floors[1], scene)
    const above = plan.instances.filter(({ proxyMm: b }) =>
      b.minX < 34000 && b.maxX > 34000 && b.minY < 20000 && b.maxY > 20000)
    expect(above.some(i => i.archetype === 'island-spine')).toBe(true)
    expect(above.every(i => i.proxyMm.minElevationMm >= 12200)).toBe(true)
    assertClear(plan)
  })
})

function published(name: string) {
  const url = new URL(`../../../public/assets/home-scenes/projects/${name}.sceneweave2.zip`, import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
}

function checkAttachment(i: RockMassInstanceV3, geology: ReturnType<typeof compileGeology>) {
  const b = i.proxyMm
  for (const x of [i.positionMm.x, b.minX, b.maxX]) for (const y of [i.positionMm.y, b.minY, b.maxY]) {
    if (geology.terrainIntervalsAt(i.floorId, { x, y }, 'excavated')
      .some(s => s.bottomElevationMm < b.maxElevationMm && s.topElevationMm > b.minElevationMm)) return true
  }
  return false
}

function unprotected(plan: RockMassPlanV3) {
  const index = createRockMassProtectionIndex(plan.protections)
  return ({ x, y }: PointMm, z: number) => !index.intersects({
    minX: x, maxX: x, minY: y, maxY: y, minElevationMm: z, maxElevationMm: z,
  })
}

function checkCurtain(plan: RockMassPlanV3, cliff: EscarpmentV2) {
  const profile = createEscarpmentProfile(cliff)
  const rocks = plan.instances.filter(i => i.hostKind === 'escarpment' && i.hostId === cliff.id)
  expect(rocks.every(i => i.scaleM[0] > i.scaleM[1])).toBe(true)
  const clear = unprotected(plan)
  let hits = 0, samples = 0
  for (let s = 250; s < profile.lengthMm; s += 500) {
    const row = profile.at(s)
    for (let z = row.bottomElevationMm + 250; z < row.topElevationMm; z += 500) {
      const t = (z - row.bottomElevationMm) / (row.topElevationMm - row.bottomElevationMm)
      const p = advance(row.pointMm, row.outward, row.offsetMm + t * row.overhangMm - 4 * t * (1 - t) * row.recessMm)
      if (!clear(p, z)) continue
      samples++
      if (rocks.some(i => covers(i, p, z))) hits++
    }
  }
  expect(samples).toBeGreaterThan(10000)
  expect(hits / samples).toBeGreaterThan(.9)
}

function checkUnderbelly(plan: RockMassPlanV3, geology: ReturnType<typeof compileGeology>) {
  const [outer] = geology.patchOutlines(plan.floorId).toSorted(([a], [b]) =>
    Math.abs(polygonAreaMm2(b)) - Math.abs(polygonAreaMm2(a)))[0]
  const ring = fluidRing(outer)
  const radius = Math.sqrt(Math.abs(polygonAreaMm2(outer)) / Math.PI)
  const inset = (p: PointMm) => ring.index.nearest(p, e => projectFluidCenterlineSegmentMm(e, p))!.separationMm / radius
  const rocks = plan.instances.filter(i => ring.contains(i.positionMm))
  const spines = rocks.filter(i => i.archetype === 'island-spine')
  expect(spines.length).toBeGreaterThanOrEqual(1)
  expect(spines.length).toBeLessThanOrEqual(3)
  expect(spines.every(i => inset(i.positionMm) > .5 && i.scaleM[0] >= 7 && i.scaleM[1] >= 7)).toBe(true)
  expect(rocks.filter(i => inset(i.positionMm) > .22 && i.scaleM[0] >= 7
    && i.scaleM[1] >= 6 && i.scaleM[2] >= 2.8).length).toBeGreaterThan(35)
  const clear = unprotected(plan)
  // Follow the polygon lip under any local road or building skirt.
  let wrapped = 0, stations = 0
  for (const edge of ring.edges) for (let s = 250; s < edge.lengthMm; s += 500) {
    const p = advance(edge.startMm, edge.flow, s)
    const host = geology.terrainIntervalsAt(plan.floorId, advance(p, edge.outward, -25), 'host')
      .find(span => span.bottom === 'floating-rock')
    if (!host) continue
    stations++
    for (let drop = 500; drop <= 3500; drop += 500) {
      const z = host.topElevationMm - drop
      if (clear(p, z) && rocks.some(i => covers(i, p, z))) {
        wrapped++
        break
      }
    }
  }
  expect(wrapped / stations).toBeGreaterThan(.9)
  const belly = { hits: 0, samples: 0 }, core = { hits: 0, samples: 0 }
  const b = ring.bounds
  for (let x = b.x + 250; x < b.x + b.width; x += 500) for (let y = b.y + 250; y < b.y + b.height; y += 500) {
    const p = point(x, y)
    if (!ring.contains(p)) continue
    const d = inset(p)
    if (d < .22) continue
    const span = geology.terrainIntervalsAt(plan.floorId, p, 'host').find(s => s.bottom === 'floating-rock')
    if (!span || !clear(p, span.bottomElevationMm)) continue
    const zone = d < .7 ? belly : core
    zone.samples++
    if (rocks.some(i => i.hostId === span.bottomEntityId && covers(i, p, span.bottomElevationMm))) zone.hits++
  }
  expect(belly.samples).toBeGreaterThan(3000)
  expect(core.samples).toBeGreaterThan(200)
  expect(belly.hits / belly.samples).toBeGreaterThan(.95)
  expect(core.hits / core.samples).toBeGreaterThan(.95)
}

describe('read-only published worlds', () => {
  it('bounds both open canyon terminals over 200 layouts with the published host and protections fixed', () => {
    const scene = prepareSpatialScene(filterSceneForAudience(published('canyon-city'), 'player'))
    const view = scene.floors.find(v => v.escarpments?.length)!
    const cliff = view.escarpments![0]
    const [start, end] = cliff.guideMm
    expect(start.y).toBe(end.y)
    const layouts = new Set<string>()
    const protection = createRockMassProtectionIndex(compileRockMassProtection(view, scene))
    let largest = 0, minimumRatio = Infinity, violations = 0
    for (let seed = 0; seed < 200; seed++) {
      // Only the candidate field changes. Keep the same immutable geological
      // scene, so changing a course can't move an obstacle out of the way.
      const plan = compileRockMassPlan({ ...view, escarpments: [{ ...cliff, seed }] }, scene)
      expect(plan.instances.length).toBeLessThanOrEqual(480)
      expect(plan.instances.some(i => protection.intersects(i.proxyMm)), String(seed)).toBe(false)
      const ledges: number[] = []
      for (const i of plan.instances) {
        if (i.hostKind !== 'escarpment') continue
        const { minX, maxX } = i.proxyMm
        const [w, d, h] = physicalSize(i)
        const extension = Math.max(start.x - minX, maxX - end.x)
        largest = Math.max(largest, extension)
        if (extension > Math.min(1000, .45 * Math.min(d, h))) violations++
        if (i.archetype !== 'fault-ledge') continue
        minimumRatio = Math.min(minimumRatio, h / w)
        ledges.push(minX, maxX)
      }
      expect(Math.min(...ledges), String(seed)).toBeLessThan(start.x + 5000)
      expect(Math.max(...ledges), String(seed)).toBeGreaterThan(end.x - 5000)
      layouts.add(ledges.join(','))
    }
    expect(layouts.size).toBe(200)
    expect(minimumRatio).toBeGreaterThanOrEqual(.30)
    expect(largest).toBeLessThanOrEqual(1000)
    expect(violations).toBe(0)
  }, 60000)

  it.each(['player', 'gm'] as const)('fits the canyon gate pier and interrupted pavilion brows for %s', audience => {
    const scene = prepareSpatialScene(filterSceneForAudience(published('canyon-city'), audience))
    const view = scene.floors.find(v => v.escarpments?.length)!
    const plan = compileRockMassPlan(view, scene)
    const rocks = plan.instances.filter(i => i.hostKind === 'escarpment')
    const jamb = rocks.find(i => i.proxyMm.minX > 46401 && i.proxyMm.maxX < 49750 && i.scaleM[0] >= 2.1 &&
      i.scaleM[2] >= 8 && covers(i, point(48262, 27670), 6470))
    expect(jamb).toBeDefined()
    const crown = rocks.filter(i => i.positionMm.x > 49750 && i.positionMm.x < 64250 &&
      i.proxyMm.minElevationMm > 14980 && i.proxyMm.maxElevationMm < 15740)
    expect(crown).toHaveLength(0)
    expect(rocks.some(i => i.id.includes(':mouth:51100:14980'))).toBe(false)
    for (const i of rocks.filter(i => i.archetype === 'overhang-brow' && i.id.includes(':mouth:'))) {
      const [width, , height] = physicalSize(i)
      expect(height).toBeGreaterThanOrEqual(700)
      expect(height / width).toBeGreaterThanOrEqual(.27)
    }
    for (const [id, top] of [['cut-117', 20520], ['cut-176', 33790]] as const) {
      const box = plan.protections.find(p => p.kind === 'cave' && p.sourceId === id)!.boxMm
      expect(box.maxElevationMm).toBe(top)
      const brows = rocks.filter(i => i.archetype === 'overhang-brow' && i.id.includes(':mouth:') &&
        i.positionMm.x > box.minX && i.positionMm.x < box.maxX &&
        i.proxyMm.minElevationMm > top && i.proxyMm.minElevationMm < top + 600)
      expect(brows.length, id).toBeGreaterThan(0)
      expect(brows.every(i => i.scaleM[0] < (box.maxX - box.minX) / 2000)).toBe(true)
    }
    const geology = compileGeology(scene)
    for (const rock of rocks) checkRoots(rock, geology)
    assertClear(plan)
  })

  it.each(['canyon-city', 'sky-island'])('isolates private changes and replays edits on %s', name => {
    const doc = published(name)
    const solve = (world: WorldDocumentV2) => {
      const scene = filterSceneForAudience(world, 'player')
      const host = scene.floors.find(v => !!v.escarpments?.length || v.floor.terrainDomain === 'patches')!
      return compileRockMassPlan(host, scene)
    }
    const before = solve(doc)
    const { positionMm: p, floorId } = before.instances.find(i => i.scaleM[0] > 9 && i.positionMm.x > 10000
      && (i.archetype === 'sedimentary-pillar' || i.archetype === 'island-spine'))!
    const camera = { ...doc.cameraViewpoints![0], id: 'private', visibility: 'gm' as const, positionMm: p, arrivalFeetMm: p }
    expect(solve({ ...doc, cameraViewpoints: [...doc.cameraViewpoints!, camera] })).toEqual(before)
    const store = new WorldStore(doc)
    expect(store.addPrivacyMask({ floorId, polygonMm: rectangle(p.x - 2500, p.y - 2500, 5000, 5000),
      bottomElevationMm: 0, topElevationMm: 50000, preservePublicRooms: false })).toBeTruthy()
    const changed = solve(store.getSnapshot())
    expect(changed.instances).not.toEqual(before.instances)
    assertClear(changed)
    expect(store.undo()).toBe(true)
    expect(solve(store.getSnapshot())).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(solve(store.getSnapshot())).toEqual(changed)
  })

  it.each(['canyon-city', 'sky-island'])('keeps %s attached, within budget and clear of every visible protection', name => {
    const doc = published(name)
    for (const audience of ['player', 'gm'] as const) {
      const raw = filterSceneForAudience(doc, audience)
      const scene = prepareSpatialScene(raw)
      const host = scene.floors.find(v => !!v.escarpments?.length || v.floor.terrainDomain === 'patches')!
      const plan = compileRockMassPlan(host, scene)
      const { instances, protections } = plan
      expect(instances.length).toBeGreaterThanOrEqual(180)
      expect(instances.length).toBeLessThanOrEqual(480)
      expect(compileRockMassPlan(raw.floors.find(v => v.floor.id === host.floor.id)!, raw)).toEqual(plan)
      assertClear(plan)
      const geology = compileGeology(scene)
      expect(instances.filter(i => !checkAttachment(i, geology))).toEqual([])
      const protectedIds = new Set(protections.map(v => v.sourceId))
      for (const floor of scene.floors) {
        for (const p of floor.props.filter(p => p.isDecoration)) expect(protectedIds.has(p.id), p.id).toBe(true)
        for (const path of floor.paths) expect(protectedIds.has(path.id), path.id).toBe(true)
        for (const wall of floor.walls) for (const opening of wall.openings) expect(protectedIds.has(opening.id)).toBe(true)
      }
      for (const cut of scene.excavations) expect(protectedIds.has(cut.id)).toBe(true)
      const types = new Set(instances.map(i => i.archetype))
      const common = ['fault-ledge', 'fissured-block', 'overhang-brow', 'weathered-shoulder']
      if (name === 'canyon-city') {
        checkCurtain(plan, host.escarpments![0])
        expect(types).toEqual(new Set([...common, 'sedimentary-pillar', 'talus-boulder', 'talus-scree']))
        expect(instances.filter(i => i.archetype === 'sedimentary-pillar').length).toBeGreaterThan(12)
        expect(instances.some(i => i.archetype === 'sedimentary-pillar' && i.scaleM[2] > 10)).toBe(true)
      } else {
        checkUnderbelly(plan, geology)
        expect(types).toEqual(new Set([...common, 'island-spine']))
        expect(new Set(instances.map(i => i.hostId)).size).toBe(3)
        expect(protections.some(p => p.kind === 'waterfall')).toBe(true)
        const cloudTop = Math.max(...scene.environment.sky!.lowClouds!.map(c => c.baseElevationMm + c.thicknessMm)
          .filter(top => top < host.floor.elevationMm))
        expect(Math.min(...instances.map(i => i.proxyMm.minElevationMm))).toBeGreaterThan(cloudTop + 850)
        const shell = [...geology.tiles(host.floor.id)].flatMap(t => t.facets.filter(f => f.kind === 'floating-rock'))
        const low = Math.min(...shell.flatMap(f => [f.a.elevationMm, f.b.elevationMm, f.c.elevationMm]))
        expect(low).toBeGreaterThan(cloudTop + 850)
        expect(low).toBeLessThan(11000)
      }
    }
  })

  it.each(['canyon-city', 'sky-island', 'cliff-fortress', 'atlantis'])('preserves the public walking arrivals of %s', name => {
    const scene = filterSceneForAudience(published(name), 'player')
    const query = compileSpatialQuery(scene)
    const arrivals = scene.cameraViewpoints.flatMap(v => v.arrivalFeetMm ?? [])
    expect(arrivals.length).toBeGreaterThan(0)
    for (const view of scene.cameraViewpoints) expect(query.mediumAt(view.positionMm)).not.toBe('solid')
    for (const feet of arrivals) expect(resolveWalkArrival(query, feet)).toMatchObject({ x: feet.x, y: feet.y })
  })

  it('keeps both end caps and every tread clear along the published cliff walks', () => {
    const scene = prepareSpatialScene(filterSceneForAudience(published('canyon-city'), 'player'))
    const query = compileSpatialQuery(scene)
    for (const path of scene.floors.flatMap(view => view.paths)) {
      if (path.kind === 'road') continue
      const [a, b] = path.centerlineMm
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 300)
      for (let i = 0; i <= steps; i++) {
        const at = (u: number, v: number) => Math.round(u + (v - u) * i / steps)
        const p = { x: at(a.x, b.x), y: at(a.y, b.y),
          elevationMm: at(path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm) }
        const feet = query.supportBelow(p, { maxRiseMm: 450, maxDropMm: 450 })
        expect(feet, path.id).toBeDefined()
        expect(query.intersectsCapsule({ ...p, elevationMm: feet!.pointMm.elevationMm + 450 },
          { radiusMm: 360, heightMm: 1250 }), path.id).toBe(false)
      }
    }
  })
})
