import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createEscarpmentProfile, createNaturalSurface, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint,
  WorldStore, type Audience, type SolidIntervalV2, type TerrainAreaV2, type WorldDocumentV2, type WorldPointMm,
} from '@sceneweave/core'
import { connectedLip, edgeEcologyLayout, planEdgeEcology } from './edge-ecology.js'
import { edgeBiome } from './edge-ecology-biome.js'
import { edgeRockMeshes, edgeSurfaces } from './edge-ecology-drape.js'
import type { EdgeEcologyInputV3, EdgeEcologyPlanV3 } from './edge-ecology-types.js'
import { advance, difference, dot, fluidRing, mix, mixPoint } from './fluid-geometry.js'
import { compileGeology, geologyForView } from './geology.js'
import { compileRockContacts } from './rock-contacts.js'
import { compileRockMassPlan } from './rock-mass.js'
import { rockProtectionIndex } from './rock-mass-protection.js'
import { prepareSpatialScene } from './spatial-query.js'

const p = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)]

function island(density = .74, seed = 19) {
  const doc = createBlankWorld({ widthMm: 34000, heightMm: 30000 })
  const floor = doc.floors[0]
  floor.terrainDomain = 'patches'
  floor.elevationMm = 22000
  doc.relations = { enabled: false, spatialVersion: 2 }
  doc.terrainAreas = [{ ...doc.terrainAreas[0], polygonMm: rect(5000, 5000, 18000, 18000),
    elevationMm: 22000, groundSupport: { mode: 'floating', seed, rootDensity: density } }]
  return doc
}

function pool(floorId: string, level: number): TerrainAreaV2 {
  return { id: 'pool', floorId, kind: 'water', priority: 2, polygonMm: rect(23100, 5000, 3500, 18000),
    material: 'water-stream', visibility: 'public', elevationMm: level - 1000,
    fluid: { liquid: 'water', mode: 'still', bank: 'rock', depthMm: 1000, surfaceElevationMm: level } }
}

function project(doc: WorldDocumentV2, audience: Audience = 'player') {
  const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
  const view = scene.floors.find(v => v.floor.terrainDomain === 'patches' || v.escarpments?.length) ?? scene.floors[0]
  return { view, scene, geology: compileGeology(scene) }
}

function published(name: string) {
  const url = new URL(`../../../public/assets/home-scenes/projects/${name}.sceneweave2.zip`, import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
}

function expectEmpty(plan: EdgeEcologyPlanV3) {
  expect(plan).toMatchObject({ pockets: [], cascades: [], runoffs: [], needsBotanicalAtlas: false })
  expect(plan.boundsMm).toBeUndefined()
}

// Independent triangle/box test. In a fixed branch frame the box enclosing
// the two expanded end rectangles contains every interpolated cross-section.
// Clip all six planes, including both radial sides and the stem's vertical pad.
type Vector = [number, number, number]
function intersectsSweep(triangle: Vector[], lo: Vector, hi: Vector) {
  let face = triangle
  for (const i of [2, 0, 1]) for (const side of [1, -1]) {
    const edge = side > 0 ? lo[i] : hi[i]
    if (face.every(v => (v[i] - edge) * side < 0)) return false
    if (face.every(v => (v[i] - edge) * side >= 0)) continue
    const clipped: Vector[] = []
    let a = face.at(-1)!
    for (const b of face) {
      if ((a[i] - edge) * (b[i] - edge) < 0) {
        const t = (edge - a[i]) / (b[i] - a[i])
        clipped.push([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)])
      }
      if ((b[i] - edge) * side >= 0) clipped.push(b)
      a = b
    }
    face = clipped
  }
  return face.length > 0
}

function sweptContacts(plan: EdgeEcologyPlanV3, input: EdgeEcologyInputV3) {
  const meshes = edgeRockMeshes(input)
  let penetrations = 0, chords = 0
  for (const group of plan.cascades) {
    const box = group.boundsMm
    const region = { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }
    const faces = [...input.geology!.facetsIn(plan.floorId, region, box.minElevationMm - 1)]
    for (const { boundsMm: b, positionsMm: v, indices } of meshes) {
      if (b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY ||
        b.maxElevationMm < box.minElevationMm || b.minElevationMm > box.maxElevationMm) continue
      const point = (i: number) => ({ x: v[3 * i], y: v[3 * i + 1], elevationMm: v[3 * i + 2] })
      for (let i = 0; i < indices.length; i += 3) {
        faces.push({ a: point(indices[i]), b: point(indices[i + 1]), c: point(indices[i + 2]), kind: 'rock' })
      }
    }
    for (const { stations } of group.branches) {
      const { positionMm: root, tangent, outward } = stations[0]
      const local = (p: WorldPointMm): Vector => [dot(difference(p, root), tangent), dot(difference(p, root), outward), p.elevationMm]
      const triangles = faces.map(f => [local(f.a), local(f.b), local(f.c)])
      const corner = (s: typeof stations[number], sign: number) => {
        const [x, y, z] = local(s.positionMm)
        return [x + sign * (s.halfWidthMm + s.safeSwayMm), y + sign * (s.depthMm / 2 + s.safeSwayMm), z + sign * s.stemRadiusMm]
      }
      // Only the embedded vertical root is exempt. Check the hidden radial
      // transition as well as the full descending foliage and terminal sway.
      for (let i = 2; i < stations.length; i++) {
        const a = stations[i - 1], b = stations[i]
        const low = corner(a, -1), otherLow = corner(b, -1), high = corner(a, 1), otherHigh = corner(b, 1)
        const lo = low.map((v, j) => Math.min(v, otherLow[j])) as Vector
        const hi = high.map((v, j) => Math.max(v, otherHigh[j])) as Vector
        if (triangles.some(t => intersectsSweep(t, lo, hi))) penetrations++
        chords++
      }
    }
  }
  return { penetrations, chords }
}

function verify(p: EdgeEcologyPlanV3, input: ReturnType<typeof project>) {
  const { view, scene, geology } = input
  const protection = rockProtectionIndex(view, scene)
  const items = [...p.pockets, ...p.cascades]
  expect(items.filter(item => protection.intersects(item.boundsMm)).map(item => item.id)).toEqual([])
  expect(new Set(items.map(item => item.id)).size).toBe(items.length)
  for (const item of items) expect(Object.values(item.boundsMm).every(Number.isSafeInteger)).toBe(true)
  expect(p.runoffs.every(d => p.pockets.some(q => q.id === d.pocketId && q.ecologyClass === d.ecologyClass))).toBe(true)
  expect(p.runoffs.length).toBe(Math.min(p.pockets.length, 32))
  for (const q of p.pockets) {
    const [min, max, low, high] = q.ecologyClass === 'lush' ? [1500, 4500, 350, 1250]
      : q.ecologyClass === 'dry' ? [450, 1500, 180, 650] : [800, 2600, 200, 750]
    expect(q.widthMm).toBeGreaterThanOrEqual(min)
    expect(q.widthMm).toBeLessThanOrEqual(max)
    expect(q.sections.length).toBeGreaterThanOrEqual(5)
    expect(q.sections.length).toBeLessThanOrEqual(11)
    expect(q.shrubs.length).toBeGreaterThan(0)
    expect(q.shrubs.every(s => s.heightMm >= low && s.heightMm <= high && s.maxSwayMm <= 45)).toBe(true)
    expect(Object.values(q.palette).flat().every(v => v >= 0 && v <= 1)).toBe(true)
    for (const [index, s] of q.sections.entries()) {
      expect(Object.values(s.pointMm).every(Number.isSafeInteger)).toBe(true)
      const spans = geology.terrainIntervalsAt(p.floorId, s.pointMm, 'excavated')
      expect(spans.some(span => Math.abs(span.topElevationMm - s.pointMm.elevationMm) <= 20)).toBe(true)
      if (index === 0) continue
      const prev = q.sections[index - 1]
      for (const inset of [0, -240]) for (const t of [.25, .5, .75, 1]) {
        const point = mixPoint(advance(prev.pointMm, prev.outward, inset), advance(s.pointMm, s.outward, inset), t)
        const elevation = mix(prev.pointMm.elevationMm, s.pointMm.elevationMm, t)
        const top = geology.terrainIntervalsAt(p.floorId, point, 'excavated').at(-1)?.topElevationMm
        expect(elevation - (top ?? -Infinity)).toBeLessThanOrEqual(20)
      }
    }
  }
  let penetrations = 0
  for (const c of p.cascades) {
    const parent = p.pockets.find(q => q.id === c.pocketId)!
    expect(c.widthMm).toBeGreaterThanOrEqual(1800)
    expect(c.widthMm).toBeLessThanOrEqual(Math.min(5500, parent.widthMm))
    expect(c.lengthMm).toBeGreaterThanOrEqual(1800)
    expect(c.lengthMm).toBeLessThanOrEqual(8500)
    expect(c.depthMm).toBeGreaterThanOrEqual(300)
    expect(c.depthMm).toBeLessThanOrEqual(900)
    expect(c.branches.length).toBeGreaterThanOrEqual(2)
    expect(c.branches.length).toBeLessThanOrEqual(4)
    expect(c.branches.filter(b => b.primary)).toHaveLength(1)
    for (const { stations, primary, lengthMm } of c.branches) {
      expect(primary ? lengthMm === c.lengthMm : lengthMm < c.lengthMm).toBe(true)
      const root = stations[0].positionMm
      expect(parent.sections.some(({ pointMm: a }) => root.x === a.x && root.y === a.y &&
        Math.abs(a.elevationMm - root.elevationMm) <= 20)).toBe(true)
      for (const { positionMm: a, outward, tangent, safeSwayMm, halfWidthMm, depthMm } of stations) {
        expect(Object.values(a).every(Number.isSafeInteger)).toBe(true)
        for (const axis of ['x', 'y'] as const) {
          const pad = Math.abs(outward[axis]) * depthMm / 2 + Math.abs(tangent[axis]) * halfWidthMm + safeSwayMm
          const b = c.boundsMm
          expect(a[axis] - pad).toBeGreaterThanOrEqual(axis === 'x' ? b.minX : b.minY)
          expect(a[axis] + pad).toBeLessThanOrEqual(axis === 'x' ? b.maxX : b.maxY)
        }
      }
      for (let i = 2; i < stations.length; i++) {
        if (geology.traceSegment(stations[i - 1].positionMm, stations[i].positionMm)) penetrations++
      }
    }
  }
  expect(penetrations).toBe(0)
}

describe('published edge ecology', () => {
  it.each(['sky-island', 'canyon-city', 'cliff-fortress'])('keeps full swept envelopes clear on %s', name => {
    const projected = project(published(name))
    const { view, scene, geology } = projected
    const rockPlan = compileRockMassPlan(view, scene)
    const contacts = compileRockContacts(view, scene, geology, rockPlan)
    const input = { ...projected, rockPlan, contacts }
    const { plan } = edgeEcologyLayout(input)
    const { penetrations, chords } = sweptContacts(plan, input)
    expect(penetrations).toBe(0)
    expect(plan.pockets.length).toBeGreaterThan(0)
    if (name === 'sky-island') expect(chords).toBeGreaterThan(100)
    else {
      expect(chords).toBe(0)
      expect(plan.cascades).toEqual([])
      expect(plan.sprayRunoffs).toEqual([])
      expect(plan.pockets.flatMap(q => q.sections).every(s => s.thicknessMm <= 160 &&
        s.drapeMm === undefined && s.undercutMm === undefined && s.crownLiftMm <= 113)).toBe(true)
    }
  }, 30000)

  it('anchors Sky crowns through the full rolled lip without using visible drape as rock support', () => {
    const projected = project(published('sky-island'))
    const { view, scene, geology } = projected
    const rockPlan = compileRockMassPlan(view, scene)
    const input = { ...projected, rockPlan, contacts: compileRockContacts(view, scene, geology, rockPlan) }
    const { plan, arcs } = edgeEcologyLayout(input)
    const surfaces = edgeSurfaces(input, geology)
    const sections = plan.pockets.flatMap(p => p.sections)
    expect(arcs.every(a => a.occupiedMm >= .5 * a.eligibleMm && a.occupiedMm <= .65 * a.eligibleMm)).toBe(true)
    expect(sections.every(s => s.thicknessMm >= 150 && s.thicknessMm <= 350 && s.crownLiftMm >= 160 &&
      s.crownLiftMm <= 320 && s.spillMm >= 300 && s.spillMm <= 700 && s.undercutMm! >= 60 && s.undercutMm! <= 140)).toBe(true)
    expect(sections.every(s => s.drapeMm! >= 250 && s.drapeMm! <= 500 || s.drapeMm! >= 600 && s.drapeMm! <= 750)).toBe(true)
    const lobes = sections.filter(s => s.drapeMm! >= 600)
    expect(lobes.length).toBeGreaterThan(0)
    expect(lobes.length).toBeLessThan(sections.length * .2)
    expect(plan.pockets.flatMap(q => q.shrubs).every(s => s.radiusMm >= 400 && s.radiusMm <= 750 &&
      s.heightMm >= 650 && s.heightMm <= 1250)).toBe(true)
    let lowerProjections = 0
    for (const q of plan.pockets) for (const s of q.sections) {
      expect(s.rockOutMm).toBe(surfaces.brow(s, s.thicknessMm, q.hostId))
      if (surfaces.brow(s, s.drapeMm!, q.hostId) > s.rockOutMm + 200) lowerProjections++
      expect(q.boundsMm.minElevationMm).toBeLessThanOrEqual(s.pointMm.elevationMm - s.drapeMm! - s.undercutMm!)
    }
    expect(lowerProjections).toBeGreaterThan(0)
    for (const c of plan.cascades) {
      const q = plan.pockets.find(q => q.id === c.pocketId)!
      for (const { stations, exposedStartU, primary } of c.branches) {
        const root = stations[0], origin = root.positionMm
        const i = q.sections.findIndex(s => s.pointMm.x === origin.x && s.pointMm.y === origin.y)
        expect(i).toBeGreaterThan(0)
        expect(i).toBeLessThan(q.sections.length - 1)
        const s = q.sections[i]
        expect(Math.abs(s.pointMm.elevationMm - origin.elevationMm)).toBeLessThanOrEqual(20)
        expect(root.stemRadiusMm).toBeGreaterThanOrEqual(primary ? 18 : 12)
        expect(root.stemRadiusMm).toBeLessThanOrEqual(primary ? 26 : 18)
        expect(exposedStartU).toBeGreaterThan(0)
        expect(exposedStartU).toBeLessThan(.18)
        const start = stations.findIndex(v => v.u === exposedStartU)
        expect(start).toBeGreaterThan(0)
        const roll = .19 + .81 * Math.sin(Math.PI * i / (q.sections.length - 1)) ** .48
        const lip = s.rockOutMm + .82 * .83 * roll * s.spillMm
        for (const [j, v] of stations.entries()) {
          const outer = dot(difference(v.positionMm, origin), s.outward) + v.depthMm / 2 + v.safeSwayMm
          if (j <= start) expect(outer).toBeLessThanOrEqual(lip)
          if (j > start) expect(v.positionMm.elevationMm).toBeLessThanOrEqual(stations[j - 1].positionMm.elevationMm)
          if (s.pointMm.elevationMm - v.positionMm.elevationMm <= s.drapeMm!) expect(outer - lip).toBeLessThanOrEqual(200)
        }
        expect(stations.some(v => v.positionMm.elevationMm === s.pointMm.elevationMm - s.drapeMm!)).toBe(true)
        const terminal = stations.find(v => v.u >= .91)!
        expect(terminal.halfWidthMm).toBeGreaterThanOrEqual(primary ? 180 : 155)
        expect(terminal.depthMm).toBeGreaterThanOrEqual(210)
      }
    }
  }, 30000)

  it('moves long groups out of the left bridge gap and wets each prominent right crown and both spill flanks', () => {
    const input = project(published('sky-island'))
    const { view, scene, geology } = input
    const rockPlan = compileRockMassPlan(view, scene)
    const { plan, arcs } = edgeEcologyLayout({ ...input, rockPlan, contacts: compileRockContacts(view, scene, geology, rockPlan) })
    const left = arcs.find(a => a.hostId === 'area-147')!
    expect(left.cascadeMm / left.eligibleMm).toBeGreaterThanOrEqual(.15)
    expect(left.cascadeMm / left.eligibleMm).toBeLessThanOrEqual(.30)
    const gap = plan.pockets.find(q => q.id === 'edge:area-147:474076549')!
    const shoulder = gap.sections[Math.floor(gap.sections.length / 2)]
    expect(edgeSurfaces({ ...input, rockPlan }, geology).facesNeighbour(shoulder, gap.hostId, gap.widthMm / 2, true)).toBe(true)
    expect(plan.cascades.some(c => c.pocketId === gap.id)).toBe(false)
    const leftHeads = plan.cascades.filter(c => c.hostId === left.hostId).flatMap(c => c.branches.map(b => b.stations[0]))
    expect(leftHeads.some(s => s.positionMm.x > 20000 && s.positionMm.y < 35000 && s.outward.x > .5)).toBe(false)

    expect(plan.runoffs).toHaveLength(32)
    expect(plan.runoffs.every(r => !r.activeSpray && r.hostId && r.sourceKind ===
      (plan.cascades.some(c => c.pocketId === r.pocketId) ? 'cascade' : 'pocket'))).toBe(true)
    for (const { hostId } of arcs) {
      const share = 32 * plan.pockets.filter(q => q.hostId === hostId).length / plan.pockets.length
      expect(Math.abs(plan.runoffs.filter(r => r.hostId === hostId).length - share)).toBeLessThan(1)
    }
    const front = plan.cascades.filter(c => c.hostId === 'area-148' && c.branches.find(b => b.primary)!.stations[0].outward.y > .5)
    expect(front.length).toBeGreaterThanOrEqual(3)
    for (const c of plan.cascades) {
      const records = plan.runoffs.filter(r => r.sourceKind === 'cascade' && r.hostId === c.hostId && r.pocketId === c.pocketId)
      expect(records).toHaveLength(1)
      const root = c.branches.find(b => b.primary)!.stations[0]
      expect(dot(difference(records[0].centerMm, root.positionMm), root.outward)).toBeGreaterThan(0)
    }
    const main = plan.pockets.filter(q => q.hostId === 'area-146').map(q => q.sections[Math.floor(q.sections.length / 2)])
    expect(main.some(s => s.pointMm.x > 65000 && s.pointMm.x < 70000 && s.pointMm.y >= 38500 && s.outward.y > .5)).toBe(true)
    const spray = plan.sprayRunoffs!
    expect(spray.length).toBeLessThanOrEqual(32)
    expect(spray.every(r => r.activeSpray && r.sourceKind === 'spray' && r.crownElevationMm === 22000 &&
      r.radiusMm >= 800 && r.radiusMm <= 1500 && r.reachMm >= 1500 && r.reachMm <= 2400)).toBe(true)
    for (const [x, side] of [[60200, -1], [65000, 1]]) {
      const flank = spray.filter(r => (r.centerMm.x - x) * side > 0)
      expect(flank.length).toBeGreaterThanOrEqual(2)
      expect(flank.some(r => Math.hypot(r.centerMm.x - x, r.centerMm.y - 43000) < r.radiusMm / 2)).toBe(true)
      const [a, b] = flank
      expect(Math.hypot(a.centerMm.x - b.centerMm.x, a.centerMm.y - b.centerMm.y)).toBeLessThan(a.radiusMm + b.radiusMm)
    }
  }, 30000)

  it.each(['sky-island', 'canyon-city', 'cliff-fortress', 'atlantis'])('fits and protects %s for both audiences', name => {
    const doc = published(name)
    for (const audience of ['player', 'gm'] as const) {
      const input = project(doc, audience)
      const { view, scene, geology } = input
      const rockPlan = compileRockMassPlan(view, scene)
      const contacts = compileRockContacts(view, scene, geology, rockPlan)
      const { plan, arcs } = edgeEcologyLayout({ ...input, rockPlan, contacts })
      expect(plan.audience).toBe(audience)
      if (name === 'atlantis') {
        expectEmpty(plan)
        continue
      }
      verify(plan, input)
      const lush = name === 'sky-island', dry = name === 'canyon-city'
      const kind = lush ? 'lush' : dry ? 'dry' : 'coastal'
      expect(new Set(plan.pockets.map(q => q.ecologyClass))).toEqual(new Set([kind]))
      expect(plan.needsBotanicalAtlas).toBe(lush)
      expect(arcs).toHaveLength(lush ? 3 : 1)
      const [min, max] = lush ? [.45, .65] : dry ? [.04, .12] : [.12, .25]
      for (const arc of arcs) {
        const host = plan.pockets.filter(q => q.hostId === arc.hostId).sort((a, b) => a.arcStartMm - b.arcStartMm)
        const perimeter = lush ? fluidRing(view.terrainAreas.find(a => a.id === arc.hostId)!.polygonMm).lengthMm
          : createEscarpmentProfile(view.escarpments![0]).lengthMm
        const gaps = host.map((q, i) => (host[i + 1]?.arcStartMm ?? host[0].arcStartMm + perimeter) - q.arcStartMm - q.arcLengthMm)
        expect(Math.min(...gaps)).toBeGreaterThan(0)
        expect(Math.max(...gaps)).toBeGreaterThan(4000)
        const occupied = host.reduce((sum, q) => sum + q.arcLengthMm, 0)
        expect(occupied / arc.eligibleMm).toBeGreaterThanOrEqual(min)
        expect(occupied / arc.eligibleMm).toBeLessThanOrEqual(max)
        const draped = plan.cascades.filter(c => c.hostId === arc.hostId).reduce((sum, c) => sum + c.widthMm, 0)
        expect(draped / arc.eligibleMm).toBeGreaterThanOrEqual(lush ? .15 : 0)
        expect(draped / arc.eligibleMm).toBeLessThanOrEqual(lush ? .30 : 0)
      }
      if (lush) {
        const bands = view.environment.sky!.lowClouds!.map(b => b.baseElevationMm + b.thicknessMm)
        const lower = Math.max(...bands.filter(z => z < view.floor.elevationMm))
        expect(plan.cascades.every(c => c.boundsMm.minElevationMm >= lower + 300)).toBe(true)
        expect(plan.cascades.filter(c => c.widthMm > 3000).length).toBeGreaterThanOrEqual(3)
        expect(scene.floors.some(v => v.spills?.length)).toBe(true)
      } else expect(plan.cascades).toEqual([])
    }
  }, 30000)
})

describe('attachment and hydrology', () => {
  it('keeps the roof connected to the owning island through an excavated gallery', () => {
    const host: SolidIntervalV2 = { floorId: 'f', entityId: 'turf', bottomEntityId: 'island', top: 'ground',
      bottom: 'floating-rock', topElevationMm: 16000, bottomElevationMm: 8000 }
    const floor: SolidIntervalV2 = { ...host, top: 'excavation-floor', entityId: 'cut', topElevationMm: 9700 }
    const roof: SolidIntervalV2 = { ...host, bottom: 'excavation-ceiling', bottomEntityId: 'cut', bottomElevationMm: 15600 }
    expect(connectedLip([host], [floor, roof], 'island')).toBe(roof)
    expect(connectedLip([host], [floor], 'island')).toBeUndefined()
    expect(connectedLip([host], [roof], 'other')).toBeUndefined()
  })

  it('responds to a visible botanical palette and seed independently of time or camera quality', () => {
    const doc = island()
    const input = project(doc)
    const original = planEdgeEcology(input)
    expect(original.cascades.length).toBeGreaterThan(1)
    expect(planEdgeEcology({ ...input, quality: 'balanced' })).toEqual(original)
    doc.environment.timeOfDay = 'night'
    expect(planEdgeEcology(project(doc))).toEqual(original)
    const seeded = planEdgeEcology(project(island(.74, 20)))
    expect(seeded.pockets.map(q => q.arcStartMm)).not.toEqual(original.pockets.map(q => q.arcStartMm))
    const nature = createNaturalSurface()
    doc.floors[0].nature = { ...nature, grass: { ...nature.grass, rootColor: '#203850', tipColor: '#698060' } }
    const tinted = planEdgeEcology(project(doc))
    expect(tinted.pockets.map(q => q.seed)).toEqual(original.pockets.map(q => q.seed))
    expect(tinted.pockets[0].palette.mainFoliageRgb).not.toEqual(original.pockets[0].palette.mainFoliageRgb)
  })

  it('excludes internal paint seams, fully obstructed lips, submerged ground and explicit zero density', () => {
    const doc = island()
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'adjacent', polygonMm: rect(23000, 5000, 6500, 18000) })
    const plan = planEdgeEcology(project(doc))
    expect(plan.pockets.length).toBeGreaterThan(3)
    for (const q of plan.pockets) for (const s of q.sections) {
      if (s.pointMm.y > 5500 && s.pointMm.y < 22500) expect(Math.abs(s.pointMm.x - 23000)).toBeGreaterThan(200)
    }
    const view = filterWorldForAudience(island(), 'player')
    const mask = { id: 'all', floorId: view.floor.id, outerMm: rect(0, 0, 34000, 30000), holesMm: [rect(9000, 9000, 9000, 9000)] }
    expectEmpty(planEdgeEcology({ view: { ...view, privacyMasks: [mask] } }))
    expectEmpty(planEdgeEcology({ view: { ...view, environment: { ...view.environment, globalWaterLevelMm: 24000 } } }))
    expectEmpty(planEdgeEcology(project(island(0))))
    expectEmpty(planEdgeEcology(project(createBlankWorld())))
  })

  it('requires both an exposed sea toe and an eligible upper crest on a directed cliff', () => {
    const doc = createBlankWorld({ widthMm: 48000, heightMm: 35000 })
    const floorId = doc.floors[0].id
    doc.terrainAreas[0].material = 'ground-rock'
    doc.escarpments = [{ id: 'scarp', floorId, seed: 9, visibility: 'public', highSide: 'left',
      guideMm: [p(2000, 12000), p(46000, 12000)],
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 14000, overhangMm: 250, recessMm: 500 }] }]
    doc.environment.globalWaterLevelMm = -800
    const plan = planEdgeEcology(project(doc))
    expect(new Set(plan.pockets.map(q => q.ecologyClass))).toEqual(new Set(['dry']))
    doc.environment.globalWaterLevelMm = 1300
    const coast = planEdgeEcology(project(doc))
    expect(new Set(coast.pockets.map(q => q.ecologyClass))).toEqual(new Set(['coastal']))
    doc.environment.globalWaterLevelMm = 15000
    expectEmpty(planEdgeEcology(project(doc)))
    delete doc.environment.globalWaterLevelMm
    delete doc.escarpments[0].seed
    expectEmpty(planEdgeEcology(project(doc)))
  })

  it('uses height-conditioned moisture and only live water sources for spray', () => {
    const view = filterWorldForAudience(island(), 'player'), floorId = view.floor.id
    const rock = geologyForView(view)
    const pointMm = { x: 22905, y: 11000, elevationMm: 22000 }
    const site = { pointMm, outward: p(1, 0), paint: view.terrainAreas[0], shelter: .5, rootDensity: .8 }
    const base = edgeBiome({ view }, rock).sample(site)!
    const lower = { ...view, terrainAreas: [...view.terrainAreas, pool(floorId, 0)] }
    expect(edgeBiome({ view: lower, contacts: compileRockContacts(lower) }, rock).sample(site)).toEqual(base)
    expect(planEdgeEcology({ view: lower })).toEqual(planEdgeEcology({ view }))
    const wet = { ...view, terrainAreas: [...view.terrainAreas, pool(floorId, 22000)] }
    const contacts = compileRockContacts(wet)!
    expect(edgeBiome({ view, contacts }, rock).sample(site)!.moisture).toBeGreaterThan(base.moisture)
    const spill = { sourceFloorId: floorId, sourceAreaId: 'pool', sourceElevationMm: 22000, landingElevationMm: 0,
      edgeMm: [p(23000, 10000), p(23000, 12500)], landingKind: 'ground' as const, landingOffsetMm: p(2500, 0) }
    expect(edgeBiome({ view: { ...view, spills: [spill] } }, rock).sample(site)!.activeSpray).toBe(false)
    expect(edgeBiome({ view: { ...wet, spills: [spill] } }, rock).sample(site)!.activeSpray).toBe(true)
    expect(edgeBiome({ view: wet }, rock).sample({ ...site, rootDensity: 0 })).toBeUndefined()
  })

  it('sources spray without vegetation and rejects private, hidden, stale, dry or mismatched water', () => {
    const base = filterWorldForAudience(island(0), 'player'), floorId = base.floor.id
    const area = { ...pool(floorId, 22000), polygonMm: rect(19800, 10000, 3400, 2500) }
    const spill = { sourceFloorId: floorId, sourceAreaId: area.id, sourceElevationMm: 22000, landingElevationMm: 0,
      edgeMm: [p(23000, 10000), p(23000, 12500)], landingKind: 'ground' as const, landingOffsetMm: p(2500, 0) }
    const view = { ...base, terrainAreas: [...base.terrainAreas, area], spills: [spill] }
    const before = planEdgeEcology({ view })
    expectEmpty(before)
    expect(before.sprayRunoffs!.length).toBe(4)
    expect(planEdgeEcology({ view })).toEqual(before)
    const absent = planEdgeEcology({ view: { ...view, spills: [] } })
    expect(absent.sprayRunoffs).toEqual([])
    expect(absent.signature).not.toBe(before.signature)
    for (const change of [
      { terrainAreas: base.terrainAreas },
      { terrainAreas: [...base.terrainAreas, { ...area, visibility: 'gm' as const }] },
      { terrainAreas: [...base.terrainAreas, { ...area, fluid: { ...area.fluid!, liquid: 'lava' as const } }] },
      { terrainAreas: [...base.terrainAreas, { ...area, layerId: 'off' }],
        layers: [{ id: 'off', order: 1, visible: false, locked: false, name: 'hidden' }] },
      { spills: [{ ...spill, sourceFloorId: 'other' }] },
      { spills: [{ ...spill, sourceElevationMm: 19000 }] },
      { spills: [{ ...spill, landingElevationMm: 22000 }] },
      { terrainAreas: [...base.terrainAreas, { ...area, polygonMm: rect(9200, 8200, 3000, 4000) }] },
      { spills: [{ ...spill, edgeMm: [p(13000, 10000), p(13000, 12500)] }] },
    ]) expect(planEdgeEcology({ view: { ...view, ...change } }).sprayRunoffs).toEqual([])

    const low = { ...pool(floorId, 0), id: 'low', polygonMm: rect(24000, 10000, 1800, 2500) }
    const fall = { id: 'fall', floorId, highRegionId: 'up', lowRegionId: 'down', highSourceId: area.id, lowSourceId: low.id,
      liquid: 'water' as const, pointsMm: spill.edgeMm, topElevationMm: 22000, bottomElevationMm: 0,
      downstreamUnit: p(1, 0), foamWidthMm: 1000, foamPolygons: [] }
    const falling = { ...view, spills: [], terrainAreas: [...view.terrainAreas, low],
      derivedRelations: { records: [], byEntityId: {}, junctions: [], foundations: [], fenceWallIds: [], falls: [fall] } }
    expect(planEdgeEcology({ view: falling }).sprayRunoffs).toEqual(before.sprayRunoffs)
    expect(planEdgeEcology({ view: { ...falling, terrainAreas: view.terrainAreas } }).sprayRunoffs).toEqual([])
  })

  it('excludes a complete spray column at a mask edge, inside a private source and across height-limited volumes', () => {
    const base = filterWorldForAudience(island(0), 'player'), floorId = base.floor.id
    const water = { ...pool(floorId, 22000), polygonMm: rect(19800, 10000, 3400, 2500) }
    const view = { ...base, terrainAreas: [...base.terrainAreas, water], spills: [{
      sourceFloorId: floorId, sourceAreaId: water.id, sourceElevationMm: 22000, landingElevationMm: 0,
      edgeMm: [p(23000, 10000), p(23000, 12500)], landingKind: 'ground' as const, landingOffsetMm: p(2500, 0) }] }
    const all = planEdgeEcology({ view }).sprayRunoffs!
    const head = all[0], { x, y } = head.centerMm
    const mask = { id: 'boundary', floorId, outerMm: rect(x + head.radiusMm - 10, y - 50, 60, 100), holesMm: [] }
    const clipped = planEdgeEcology({ view: { ...view, privacyMasks: [mask] } }).sprayRunoffs!
    expect(clipped.length).toBeGreaterThan(0)
    expect(clipped.some(r => r.id === head.id)).toBe(false)
    const volume = { ...mask, bottomElevationMm: 22000 - head.reachMm - 100, topElevationMm: 22000 - head.reachMm + 5 }
    for (const box of [volume, { ...volume, bottomElevationMm: 22100, topElevationMm: 22200 }]) {
      expect(planEdgeEcology({ view: { ...view, privacyVolumes: [box] } }).sprayRunoffs!.some(r => r.id === head.id)).toBe(false)
    }
    const above = { ...volume, bottomElevationMm: 23000, topElevationMm: 24000 }
    expect(planEdgeEcology({ view: { ...view, privacyVolumes: [above] } }).sprayRunoffs).toEqual(all)
    const hidden = { ...mask, outerMm: rect(22900, 11000, 250, 100) }
    expect(planEdgeEcology({ view: { ...view, privacyMasks: [hidden] } }).sprayRunoffs).toEqual([])
    expect(planEdgeEcology({ view: { ...view, privacyVolumes: [{ ...volume, outerMm: hidden.outerMm }] } }).sprayRunoffs).toEqual([])
  })

  it('leaves upper clouds alone and re-solves the full sweep above lower clouds and walkable floors', () => {
    const doc = island()
    const before = planEdgeEcology(project(doc))
    const upper = { baseElevationMm: 28800, thicknessMm: 5100 }
    doc.environment.sky = { lowClouds: [upper] }
    expect(planEdgeEcology(project(doc))).toEqual(before)
    doc.environment.sky.lowClouds!.push({ baseElevationMm: 16000, thicknessMm: 1850 })
    const clipped = planEdgeEcology(project(doc))
    expect(clipped.cascades.length).toBeGreaterThan(0)
    expect(clipped.cascades.every(c => c.boundsMm.minElevationMm >= 18150)).toBe(true)
    doc.environment.sky = { lowClouds: [upper] }
    doc.floors.push({ ...doc.floors[0], id: 'walkway', index: -1, elevationMm: 17200, terrainDomain: 'continuous' })
    const above = planEdgeEcology(project(doc))
    expect(above.cascades.length).toBeGreaterThan(0)
    expect(above.cascades.every(c => c.boundsMm.minElevationMm >= 19400)).toBe(true)
  })
})

describe('projection safety and reproducibility', () => {
  it('keeps private edits, secret doors, annotations and concealed sources out of player bytes', () => {
    const doc = island(), floorId = doc.floors[0].id
    const solve = (world: WorldDocumentV2) => {
      const input = project(world)
      return JSON.stringify(planEdgeEcology({ ...input, contacts: compileRockContacts(input.view, input.scene, input.geology) }))
    }
    const positionMm = p(5200, 13700)
    doc.props.push({ id: 'post', floorId, positionMm, sizeMm: { width: 450, depth: 400, height: 1200 }, name: 'post',
      rotationDeg: 35, elevationMm: 22000, category: 'generic', visibility: 'public', layer: 'object', isDecoration: true })
    doc.walls.push({ id: 'wall', floorId, startMm: p(8700, 5500), endMm: p(15800, 5500), thicknessMm: 160,
      heightMm: 2700, elevationMm: 22000, style: 'ruins-stone', roomIds: [], blocksSight: true, blocksMovement: true, openings: [] })
    doc.privacyMasks.push({ floorId, id: 'public cover', polygonMm: rect(15300, 18500, 10000, 6500), preservePublicRooms: false })
    const original = solve(doc)
    doc.props.push({ ...doc.props[0], id: 'hidden', visibility: 'gm', sizeMm: { width: 15700, depth: 15500, height: 7500 } })
    doc.terrainAreas.push({ ...pool(floorId, 22000), visibility: 'gm' })
    doc.excavations = [{ id: 'secret-cave', floorId, terrainFloorId: floorId, visibility: 'gm', polygonMm: rect(4600, 8600, 6000, 6800),
      bottomElevationMm: 17700, clearHeightMm: 3600 }]
    doc.notes.push({ id: 'private', floorId, text: 'secret', kind: 'note', positionMm, visibility: 'gm' })
    doc.rooms.push({ id: 'secret-room', floorId, name: 'private room', purpose: '', visibility: 'gm', floorMaterial: 'stone-floor',
      elevationMm: 22000, polygonMm: rect(18600, 20500, 3300, 2200) })
    doc.walls[0].openings.push({ id: 'passage', kind: 'door', wallId: 'wall', centerOffsetMm: 3600, widthMm: 1800,
      heightMm: 2200, sillMm: 0, state: 'closed', locked: true, secret: true, revealed: false })
    expect(solve(doc)).toBe(original)
    doc.privacyMasks[0].id = 'different private label'
    doc.rooms[0].polygonMm = rect(19100, 20500, 2400, 2300)
    doc.terrainAreas[1].polygonMm = rect(2000, 3000, 7500, 14500)
    expect(solve(doc)).toBe(original)
    expect(JSON.stringify(planEdgeEcology(project(doc, 'gm')))).not.toBe(original)
    expect(solve(doc)).toBe(original)
  })

  it('replays a visible height-conditioned exclusion and its runoffs exactly through WorldStore', () => {
    const store = new WorldStore(island())
    const solve = () => JSON.stringify(planEdgeEcology(project(store.getSnapshot())))
    const before = solve()
    expect(store.addPrivacyMask({ floorId: store.getSnapshot().floors[0].id, polygonMm: rect(0, 0, 14000, 30000),
      bottomElevationMm: 11000, topElevationMm: 25000, preservePublicRooms: false })).toBeTruthy()
    const after = solve()
    expect(after).not.toBe(before)
    expect(store.undo()).toBe(true)
    expect(solve()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(solve()).toBe(after)
  })

  it('reserves a rotated sibling-floor cantilever even when marked as decoration', () => {
    const doc = island()
    const baseline = planEdgeEcology(project(doc))
    const { positionMm } = baseline.cascades[0].branches[0].stations.at(-2)!
    doc.floors.push({ ...doc.floors[0], id: 'lower', elevationMm: positionMm.elevationMm, terrainDomain: 'none', index: -1 })
    doc.props.push({ id: 'balcony', floorId: 'lower', positionMm: p(positionMm.x, positionMm.y), elevationMm: positionMm.elevationMm,
      rotationDeg: 47, name: 'balcony', category: 'generic', layer: 'object', visibility: 'public', isDecoration: true,
      sizeMm: { width: 8000, depth: 2400, height: 1000 } })
    const input = project(doc), after = planEdgeEcology(input)
    expect(after.cascades.length).toBeGreaterThan(0)
    expect(after.cascades).not.toEqual(baseline.cascades)
    verify(after, input)
  })

  it('rejects mixed document, audience, floor, contact raster and instance projections', () => {
    const input = project(island()), { view, geology, scene } = input
    const surfaces = { sourceId: view.sourceId, audience: view.audience, floorId: view.floor.id, meshes: [], quality: 'high' as const }
    const rockPlan = compileRockMassPlan(view, scene)
    const contacts = compileRockContacts({ ...view, terrainAreas: [...view.terrainAreas, pool(view.floor.id, 22000)] })!
    for (const mix of [
      { scene: { ...scene, audience: 'gm' as const } },
      { scene: { ...scene, floors: [] } },
      { geology: { ...geology, sourceId: 'other' } },
      { surfaces: { ...surfaces, sourceId: 'other' } },
      { surfaces: { ...surfaces, floorId: 'other' } },
      { surfaces: { ...surfaces, audience: 'gm' as const } },
      { rockPlan: { ...rockPlan, floorId: 'other' } },
      { rockPlan: { ...rockPlan, audience: 'gm' as const } },
      { contacts: { ...contacts, audience: 'gm' as const } },
    ]) expect(() => planEdgeEcology({ view, ...mix })).toThrow()
  })
})
