import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type WorldPointMm } from '@sceneweave/core'
import { edgeSurfaces } from './edge-ecology-drape.js'
import type { EdgeEcologyInputV3, RockSurfaceMeshV3 } from './edge-ecology-types.js'
import { advance, difference, dot, mix } from './fluid-geometry.js'
import { geologyForView } from './geology.js'
import { rockProxyBox } from './rock-mass-shared.js'

const origin = { x: 15980, y: 16500, elevationMm: 22000 }
const tangent = { x: .8, y: -.6 }, outward = { x: .6, y: .8 }
const frame = { pointMm: origin, tangent, outward }
const branch = { id: 'stem', primary: true, lengthMm: 7400, halfWidthMm: 710, depthMm: 790, seed: 382, spread: -220 }
const radius = (p: WorldPointMm) => dot(difference(p, origin), outward)
const drop = (p: WorldPointMm) => origin.elevationMm - p.elevationMm

function brow(profile: number[][], left = -1500, right = 1500): RockSurfaceMeshV3 {
  const coords: number[] = [], indices: number[] = []
  for (const [d, r] of profile) {
    const start = coords.length / 3
    for (const s of [left, right]) {
      const p = advance(advance(origin, tangent, s), outward, r)
      coords.push(p.x, p.y, origin.elevationMm - d)
    }
    if (start) indices.push(start - 2, start - 1, start, start - 1, start + 1, start)
  }
  return { id: 'brow', hostId: 'ledge', hostKind: 'floating-island', positionsMm: new Float32Array(coords),
    indices: new Uint16Array(indices), boundsMm: { minX: 11000, maxX: 22000, minY: 11000, maxY: 22000,
      minElevationMm: 13000, maxElevationMm: 22400 } }
}

function fixture(meshes: RockSurfaceMeshV3[]): EdgeEcologyInputV3 {
  const doc = createBlankWorld({ widthMm: 36000, heightMm: 36000 })
  doc.floors[0].terrainDomain = 'none'
  const view = filterWorldForAudience(doc, 'player')
  return { view, surfaces: { sourceId: view.sourceId, audience: view.audience, floorId: view.floor.id, quality: 'high', meshes } }
}

describe('selected-LOD rock drape', () => {
  it('keeps exact grid-edge ledges through narrower retries and a second sweep in the same solver', () => {
    const ledge = brow([[960, 10], [1120, 1740], [1280, 10]], 200, 400)
    const wall = brow([[0, 0], [8000, 0]])
    const behind = brow([[960, -220], [1120, -160], [1280, -220]], -600, 600)
    const source = fixture([ledge, wall])
    const expected = edgeSurfaces(source, geologyForView(source.view)).drape(frame, branch)!
    expect(Math.max(...expected.stations.map(s => radius(s.positionMm)))).toBeGreaterThan(1740)
    const crowded = fixture([wall, behind, ledge])
    const solver = edgeSurfaces(crowded, geologyForView(crowded.view))
    expect(solver.drape(frame, branch)).toEqual(expected)
    solver.drape(frame, { ...branch, spread: -1440, halfWidthMm: 1250 })
    expect(solver.drape(frame, branch)).toEqual(expected)
  })

  it.each([824, 1419, 2261])('clears the full swept cross-section on a rotated %i mm brow across a tile boundary', projection => {
    const profile = [[0, 0], [265, 220], [1049, projection], [1073, projection], [1815, 120], [2300, -350], [8000, -610]]
    const input = fixture([brow(profile)])
    const solver = edgeSurfaces(input, geologyForView(input.view))
    const { stations } = solver.drape(frame, branch)!
    expect(stations.length).toBeGreaterThan(6)
    expect(Math.abs(drop(stations[0].positionMm))).toBeLessThanOrEqual(20)
    expect(radius(stations[0].positionMm)).toBeCloseTo(0)
    expect(stations[0].safeSwayMm).toBe(0)
    expect(stations.at(-1)!.safeSwayMm).toBeGreaterThan(45)
    expect(stations.at(-1)!.halfWidthMm).toBeLessThan(80)
    // Independent continuous test. On each overlap of a stem segment and a
    // rock facet, both inner r and the analytic cliff are affine in drop.
    // Their minimum separation occurs at one of the two interval ends.
    let exposed = 0, penetrations = 0
    for (let i = 1; i < stations.length; i++) {
      const a = stations[i - 1], b = stations[i]
      const da = drop(a.positionMm), db = drop(b.positionMm)
      expect(a.u).toBeLessThan(b.u)
      if (db < 0) continue
      for (let j = 1; j < profile.length; j++) {
        const [lo, near] = profile[j - 1], [hi, far] = profile[j]
        if (db < lo || da > hi) continue
        for (const d of [Math.max(da, lo), Math.min(db, hi)]) {
          const f = (d - da) / (db - da)
          const stone = mix(near, far, (d - lo) / (hi - lo))
          const stem = mix(radius(a.positionMm), radius(b.positionMm), f)
          const thickness = mix(a.depthMm / 2 + a.safeSwayMm, b.depthMm / 2 + b.safeSwayMm, f)
          if (stem <= stone) penetrations++
          expect(stem - thickness - stone).toBeGreaterThanOrEqual(15)
          exposed++
        }
      }
    }
    expect(exposed).toBeGreaterThan(12)
    expect(penetrations).toBe(0)
    // The old fixed correction was inside all three brows.
    expect(projection).toBeGreaterThan(245)
    const tail = stations.at(-1)!, prior = stations.at(-2)!
    expect(radius(tail.positionMm)).toBeLessThan(projection)
    expect(Math.abs(radius(tail.positionMm) - radius(prior.positionMm))).toBeLessThan(80)
  })

  it('captures a projecting sliver missed by the central ray and both coarse row centres', () => {
    const narrow = brow([[1003, 20], [1011, 2120], [1019, 20]], 310, 355)
    const input = fixture([brow([[0, 0], [8000, 0]]), narrow])
    const { stations } = edgeSurfaces(input, geologyForView(input.view)).drape(frame, branch)!
    const i = stations.findIndex(s => drop(s.positionMm) > 1011)
    const a = stations[i - 1], b = stations[i]
    const t = (1011 - drop(a.positionMm)) / (drop(b.positionMm) - drop(a.positionMm))
    const inside = mix(radius(a.positionMm) - a.depthMm / 2 - a.safeSwayMm,
      radius(b.positionMm) - b.depthMm / 2 - b.safeSwayMm, t)
    expect(inside).toBeGreaterThanOrEqual(2135)
    expect(mix(a.halfWidthMm, b.halfWidthMm, t)).toBeGreaterThan(355)
  })

  it('uses the oriented rock span only without buffers and never treats proxy padding as support', () => {
    const input = fixture([brow([[0, 0], [200, 135], [8000, 135]])])
    const positionMm = { ...advance(origin, outward, 460), elevationMm: 21000 }
    const rotationRad = [0, Math.atan2(outward.x, outward.y), 0] as const
    const geology = geologyForView(input.view)
    const rockPlan = { audience: input.view.audience, floorId: input.view.floor.id, protections: [], rejectedCount: 0, instances: [{
      id: 'brow', hostId: 'ledge', hostKind: 'floating-island', floorId: input.view.floor.id, positionMm, rotationRad,
      archetype: 'overhang-brow', role: 'structural', lithology: 'granite', tileKey: '0:1',
      seed: 13, shade: 1, scaleM: [3, 3, 2], proxyMm: rockProxyBox(positionMm, [6000, 8000, 3300], rotationRad),
    }] } as const
    const real = edgeSurfaces({ ...input, rockPlan }, geology)
    expect(real.brow(frame, 350)).toBe(135)
    expect(real.drape(frame, branch)).toEqual(edgeSurfaces(input, geology).drape(frame, branch))
    const fallback = edgeSurfaces({ view: input.view, rockPlan }, geology).drape(frame, branch)!
    expect(Math.max(...fallback.stations.map(s => radius(s.positionMm)))).toBeGreaterThan(1800)
    expect(Math.max(...real.drape(frame, branch)!.stations.map(s => radius(s.positionMm)))).toBeLessThan(650)
  })

  it('rejects an infeasible crown and declines to bridge a disconnected shelf', () => {
    const input = fixture([brow([[0, 0], [8000, 0]]), brow([[0, 3200], [600, 3200]])])
    const solver = edgeSurfaces(input, geologyForView(input.view))
    expect(solver.brow(frame, 300)).toBe(0)
    expect(solver.drape(frame, branch)).toBeUndefined()
  })

  it('keeps a narrow hidden radial transition and descends within the supported roll before opening out', () => {
    const input = fixture([brow([[0, 0], [170, 115], [640, 150], [8000, -350]])])
    const solver = edgeSurfaces(input, geologyForView(input.view))
    const section = { ...frame, thicknessMm: 170, rockOutMm: solver.brow(frame, 170, 'ledge'),
      spillMm: 510, crownLiftMm: 240, drapeMm: 450, undercutMm: 95 }
    const lip = section.rockOutMm + .82 * .83 * section.spillMm
    for (const primary of [true, false]) {
      const { stations, exposedStartU } = solver.drape(section, { ...branch, primary })!
      const start = stations.findIndex(s => s.u === exposedStartU)
      expect(start).toBeGreaterThan(0)
      expect(exposedStartU).toBeLessThan(.18)
      const stem = stations[0].stemRadiusMm
      expect(stem).toBeGreaterThanOrEqual(primary ? 18 : 12)
      expect(stem).toBeLessThanOrEqual(primary ? 26 : 18)
      expect(stations.slice(0, start + 1).every(s => s.halfWidthMm === stem &&
        radius(s.positionMm) + s.depthMm / 2 <= lip && -drop(s.positionMm) + stem < section.crownLiftMm)).toBe(true)
      for (let i = start + 1; i < stations.length; i++) {
        const s = stations[i]
        expect(drop(s.positionMm)).toBeGreaterThan(drop(stations[i - 1].positionMm))
        if (drop(s.positionMm) <= section.drapeMm) {
          expect(radius(s.positionMm) + s.depthMm / 2 + s.safeSwayMm - lip).toBeLessThanOrEqual(200)
        }
      }
      const terminal = stations.find(s => s.u >= .91)!
      expect(terminal.u).toBeLessThan(.94)
      expect(terminal.halfWidthMm).toBeGreaterThanOrEqual(145)
      expect(stations.at(-1)!.halfWidthMm).toBeLessThan(terminal.halfWidthMm)
    }
  })

  it('does not count a deep projecting face as turf support or pull the solved turn inside it', () => {
    const input = fixture([brow([[0, 0], [180, 110], [275, 130], [360, 1280], [2400, 1320], [8000, 300]])])
    const solver = edgeSurfaces(input, geologyForView(input.view))
    const section = { ...frame, thicknessMm: 180, rockOutMm: solver.brow(frame, 180, 'ledge'),
      spillMm: 480, crownLiftMm: 290, drapeMm: 650, undercutMm: 80 }
    expect(section.rockOutMm).toBe(110)
    expect(solver.brow(frame, section.drapeMm, 'ledge')).toBeGreaterThan(1200)
    expect(solver.drape(section, branch)).toBeUndefined()
  })

  it('distinguishes another island’s projecting head from the host and from deep or lateral obstructions', () => {
    const own = brow([[100, 120], [2100, 670]])
    const across = { ...brow([[120, 6200], [1600, 5750]]), hostId: 'opposite' }
    const neck = (mesh: RockSurfaceMeshV3, approach = true) => {
      const input = fixture([own, mesh])
      return edgeSurfaces(input, geologyForView(input.view)).facesNeighbour(frame, own.hostId, 1300, approach)
    }
    expect(neck(across)).toBe(true)
    expect(neck(across, false)).toBe(false)
    expect(neck({ ...across, hostId: own.hostId })).toBe(false)
    expect(neck({ ...brow([[3400, 3500], [6200, 3600]]), hostId: 'opposite' })).toBe(false)
    expect(neck({ ...brow([[100, 3200], [1600, 3550]], 3800, 5000), hostId: 'opposite' })).toBe(false)
  })

  it('uses only a connected upper ledge of this owner for support, but clears every neighbouring obstruction', () => {
    const ledge = brow([[0, -80], [25, 940], [1300, 940]])
    const neighbour = { ...brow([[25, 940], [250, 1460], [1450, 1600]]), id: 'next', hostId: 'other' }
    const loose = { ...neighbour, hostId: ledge.hostId, id: 'loose', hostKind: 'talus' as const }
    const input = fixture([ledge, neighbour, loose])
    const solver = edgeSurfaces(input, geologyForView(input.view))
    expect(solver.brow(frame, 300, ledge.hostId)).toBe(940)
    expect(solver.drape(frame, branch)!.stations.some(s => radius(s.positionMm) > 1600)).toBe(true)
    const missing = fixture([loose])
    expect(edgeSurfaces(missing, geologyForView(missing.view)).brow(frame, 300, ledge.hostId)).toBe(0)
  })
})
