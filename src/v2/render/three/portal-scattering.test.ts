import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, parseWorldBlueprint, type WallV2, type WorldDocumentV2 } from '@sceneweave/core'
import { A4_PORTAL_USERDATA_KEY, compileGeology, compileSpatialQuery, extractExcavationApertures, prepareSpatialScene,
  type PortalApertureV3 } from '@sceneweave/terrain'
import { A4_LOOK_CALIBRATIONS } from './a4-contract.js'
import { PortalScattering, portalShader } from './portal-scattering.js'
import { mediumOptics } from './medium-optics.js'

const cal = A4_LOOK_CALIBRATIONS.monumental
const eye = { x: 6000, y: 14000, elevationMm: 1400 }
const wall: WallV2 = {
  id: 'wall', floorId: 'ground', startMm: { x: 1000, y: 8000 }, endMm: { x: 11000, y: 8000 },
  thicknessMm: 220, heightMm: 3500, elevationMm: 0, style: 'plaster-timber', roomIds: [],
  blocksSight: true, blocksMovement: true, openings: [{
    id: 'portal', wallId: 'wall', kind: 'door', centerOffsetMm: 5000, widthMm: 2200, heightMm: 3000,
    sillMm: 0, state: 'open', locked: false, secret: false, revealed: false, style: 'archway',
  }],
}
function example() {
  const world = createBlankWorld()
  world.walls = [structuredClone(wall)]
  world.lights = [{ id: 'lamp', floorId: 'ground', positionMm: { x: 6000, y: 6000 }, elevationMm: 1500,
    radiusMm: 4500, intensity: 8, color: '#ffad45', visibility: 'public' }]
  return world
}

function project(world: WorldDocumentV2, audience: 'gm' | 'player' = 'player', root = new THREE.Group(), supplied = true) {
  const scene = filterSceneForAudience(world, audience)
  const publicScene = { ...filterSceneForAudience(world, 'player'), audience: 'player' as const }
  const pass = new PortalScattering()
  pass.project(scene.floors[0], { spatial: { scene, composition: 'world' }, publicScene: supplied ? publicScene : undefined }, root)
  return pass
}

function published(name: string) {
  const url = new URL('../../../../public/assets/home-scenes/projects/' + name + '.sceneweave2.zip', import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
}

function cave(width = 4000, height = 4000, depth = 8000, normal = { x: 0, y: 1 }) {
  const world = createBlankWorld({ widthMm: 50000, heightMm: 50000 })
  const at = (z: number, u = 0, v = 0) => ({
    x: Math.round(20000 + normal.x * z + normal.y * u), y: Math.round(20000 + normal.y * z - normal.x * u),
    elevationMm: 500 + height / 2 + v,
  })
  const xy = (z: number, u = 0) => {
    const { x, y } = at(z, u)
    return { x, y }
  }
  const mouth: PortalApertureV3 = { id: 'mouth', floorId: 'ground', sourceKind: 'excavation', spaceId: 'cut',
    shape: 'rect', outward: normal, centerMm: at(0), halfWidthMm: width / 2, halfHeightMm: height / 2,
    sillElevationMm: 500, archFraction: 0 }
  const cut = { id: 'cut', floorId: 'ground', terrainFloorId: 'ground', visibility: 'public' as const,
    bottomElevationMm: 500, clearHeightMm: height,
    polygonMm: [xy(0, -width / 2), xy(0, width / 2), xy(-depth, width / 2), xy(-depth, -width / 2)] }
  world.excavations = [cut]
  const lamp: WorldDocumentV2['lights'][number] = { ...example().lights[0], spaceId: cut.id, positionMm: xy(-width * .4),
    radiusMm: width, elevationMm: at(0).elevationMm }
  world.lights = [lamp]
  const root = new THREE.Group()
  root.userData[A4_PORTAL_USERDATA_KEY] = [mouth]
  const pass = () => project(world, 'player', root)
  return { world, mouth, cut, lamp, root, at, xy, pass }
}

describe('published excavation scattering', () => {
  it.each(['canyon-city', 'cliff-fortress'])('qualifies every public %s mouth identically in player and GM projections', name => {
    const doc = published(name)
    const canyon = name === 'canyon-city'
    const expected = canyon ? ['cut-87', 'cut-108', 'cut-117', 'cut-150', 'cut-165', 'cut-176', 'cut-236'] : ['cut-192', 'cut-219']
    const baseline: Float32Array[] = []
    for (const audience of ['player', 'gm'] as const) {
      const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
      const geology = compileGeology(scene)
      const mouths = scene.floors.flatMap(v => extractExcavationApertures(v, geology, scene))
      expect(mouths.map(m => m.spaceId).sort()).toEqual([...expected].sort())
      const root = new THREE.Group()
      root.userData[A4_PORTAL_USERDATA_KEY] = mouths
      const pass = project(doc, audience, root)
      const qualified = pass['clusters'].filter(c => c.aperture.sourceKind === 'excavation')
      expect(qualified.map(c => c.aperture.spaceId).sort()).toEqual(canyon
        ? ['cut-108', 'cut-150', 'cut-165', 'cut-87'] : ['cut-192'])
      const gate = qualified.find(c => c.aperture.spaceId === (canyon ? 'cut-87' : 'cut-192'))!
      expect(gate.energy).toBeCloseTo(canyon ? .99959 : .99129, 5)
      expect(gate.cavity?.enclosure).toBe(1)
      expect(gate.cavity!.depthMm / 1000).toBeCloseTo(canyon ? 23.741 : 17.413, 3)
      if (canyon) {
        for (const [id, e] of [['cut-108', .926], ['cut-150', .056], ['cut-165', .829]] as const) {
          expect(qualified.find(c => c.aperture.spaceId === id)!.cavity?.enclosure).toBeCloseTo(e, 3)
        }
      }
      let index = 0
      for (const look of ['miniature', 'monumental'] as const) {
        const small = look === 'miniature'
        for (const [pose, camera] of scene.cameraViewpoints.slice(0, canyon ? 3 : 1).entries()) {
          const table = pass.update(camera.positionMm, 'high', A4_LOOK_CALIBRATIONS[look], canyon ? 2.360003 : 4.204688)
          const data = table.swPortalData as Float32Array
          if (audience === 'player') baseline.push(data.slice())
          else expect(data).toEqual(baseline[index++])
          const slot = (id: string) => {
            const { centerMm: p } = mouths.find(a => a.spaceId === id)!
            for (let i = 0; i < table.swPortalCount * 16; i += 16) {
              if (data[i] === Math.fround(p.x / 1000) && data[i + 1] === Math.fround(p.elevationMm / 1000)
                && data[i + 2] === Math.fround(p.y / 1000)) return data.slice(i, i + 16)
            }
          }
          expect([table.swPortalGain, table.swPortalGrazing]).toEqual(small ? [.13, .025] : [.29, .060])
          if (canyon) {
            expect(slot('cut-176')).toBeUndefined() // Songfeng
            expect(slot('cut-117')).toBeUndefined() // Lower Pavilions
            expect(slot('cut-236')).toBeUndefined()
            const gate = slot('cut-87')!
            if (pose === 0) {
              expect(gate[7]).toBeCloseTo(small ? 7.92 : 11.21, 3)
              expect(gate[11]).toBe(1)
            } else if (pose === 1) {
              expect(gate[7]).toBeCloseTo(small ? 4.328 : 6.126, 3)
              expect(gate[11]).toBeCloseTo(.229, 4)
              expect(gate[14]).toBeCloseTo(small ? .06558 : .10929, 5)
              expect(slot('cut-150')![7]).toBeCloseTo(1.838, 3)
              expect(slot('cut-150')![11]).toBeCloseTo(.0171, 4)
            }
          } else {
            const seaGate = slot('cut-192')!
            expect(seaGate[7]).toBe(small ? 9 : 15)
            expect(seaGate[11]).toBe(1)
            expect(seaGate[14]).toBeCloseTo(small ? .12 : .20, 6)
            expect(slot('cut-219')).toBeUndefined()
          }
        }
      }
    }
  }, 25000)

  it('admits exactly the five recessed Sea Gate sources before lamp saturation', () => {
    const doc = published('cliff-fortress')
    const scene = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
    const root = new THREE.Group()
    root.userData[A4_PORTAL_USERDATA_KEY] = scene.floors.flatMap(v => extractExcavationApertures(v, compileGeology(scene), scene))
    const sources = doc.lights.filter(l => l.spaceId === 'cut-192').filter(light => {
      const pass = project({ ...doc, lights: [light] }, 'player', root)
      return pass['clusters'].some(c => c.aperture.spaceId === 'cut-192' && c.cavity)
    })
    expect(sources.map(l => l.id)).toEqual(['light-198', 'light-202', 'light-206', 'light-207', 'light-208'])
  }, 25000)

  it('keeps every Atlantis camera free of portals', () => {
    const doc = published('atlantis')
    for (const audience of ['player', 'gm'] as const) {
      const pass = project(doc, audience)
      expect(pass['clusters']).toHaveLength(0)
      for (const camera of doc.cameraViewpoints!) expect(pass.update(camera.positionMm, 'high', cal, 3).swPortalCount).toBe(0)
    }
  }, 15000)
})

describe('excavation geometry and camera response', () => {
  it('measures only illuminated mouths and stops on two agreeing saturated clearance probes', () => {
    const { world, lamp, root } = cave(4000, 4000, 14000)
    for (const eligible of [false, true]) {
      lamp.positionMm = { x: 20000, y: eligible ? 18400 : 7200 }
      const scene = prepareSpatialScene(filterSceneForAudience(world, 'player'))
      const trace = vi.spyOn(compileSpatialQuery(scene), 'traceSegment')
      const pass = new PortalScattering()
      try {
        pass.project(scene.floors[0], { spatial: { scene, composition: 'world' } }, root)
        expect(trace).toHaveBeenCalledTimes(eligible ? 2 : 0)
        expect(pass['clusters']).toHaveLength(eligible ? 1 : 0)
      } finally { trace.mockRestore() }
    }
  })

  it('uses local aperture distances for rotated and uniformly scaled caves', () => {
    for (const scale of [.5, 1, 2]) {
      const size = 4000 * scale
      const { at, pass } = cave(size, size, 2 * size, { x: .6, y: .8 })
      const p = pass()
      const sample = (z: number, u = 0, v = 0) =>
        (p.update(at(z, u, v), 'high', cal, 10).swPortalData as Float32Array).slice(0, 16)
      const far = sample(3 * size)
      expect(far[7]).toBeCloseTo(3.4 * scale, 5)
      expect(far[11]).toBe(1)
      const near = sample(.5 * size)
      expect(near[7]).toBeCloseTo(1.7 * scale, 5)
      expect(near[11]).toBeCloseTo(.15, 6)
      expect(near[14]).toBeCloseTo(.10, 6)
      expect(sample(.5 * size, .5 * size, .5 * size)).toEqual(near)
      expect(sample(.5 * size, 3 * size)[11]).toBe(1)
      expect(sample(.5 * size, 0, 3 * size)[11]).toBe(1)
    }
  })

  it.each([[6000, 4000, 3200], [3000, 10000, 12000]])('rejects a %i by %i opening with depth %i even under saturated lamps',
    (width, height, depth) => {
      const { pass, at } = cave(width, height, depth)
      expect(pass().update(at(15000), 'high', cal, 100).swPortalCount).toBe(0)
    })

  it('stops at the first connected exit of a concave cut and keeps the median of its three traces', () => {
    const { cut, xy, at, pass } = cave()
    // A hooked notch leaves 8, 2 and 6 metres at the three offsets. Only
    // the centreline exits at 2 m and then enters the rear chamber again.
    cut.polygonMm = [xy(0, -2000), xy(0, 2000), xy(-6000, 2000), xy(-6000, 250), xy(-2000, 250),
      xy(-2000, -250), xy(-6500, -250), xy(-6500, 2000), xy(-8000, 2000), xy(-8000, -2000)]
    const data = pass().update(at(12000), 'high', cal, 10).swPortalData
    expect(data[7]).toBeCloseTo(1.8, 6)
    expect(data[11]).toBe(1)
  })

  it('attenuates after lamp saturation and fades continuously through the plume and mouth plane', () => {
    const { at, pass } = cave(4000, 4000, 3000)
    const p = pass()
    const sample = (z: number, lamps = 10) => p.update(at(z), 'high', cal, lamps).swPortalData[11] as number
    expect(sample(12000)).toBe(.5)
    expect(sample(12000, 100)).toBe(.5)
    expect(sample(12000, 1)).toBeLessThan(.5)
    expect(p.table.swPortalData[7]).toBeCloseTo(.75 * .9 * 3, 6)
    expect(p.table.swPortalData[14]).toBeCloseTo(.75 * .20, 6)
    expect(sample(6400)).toBeCloseTo(.5 * (.15 + .85 * .5), 6)
    expect(sample(700)).toBeCloseTo(.5 * .15 * .5, 6)
    for (const z of [0, 1013, 1400, 2800, 10000]) {
      const before = sample(z - 1), after = sample(z + 1)
      expect(after).toBeGreaterThanOrEqual(before)
      expect(after - before).toBeLessThan(.0002)
    }
    expect(sample(-100)).toBe(0)
    expect(p.table.swPortalCount).toBe(0)
    expect(sample(0)).toBe(0)
  })

  it('ranks saturated, camera-attenuated energy before the three-slot cutoff even with a stationary eye', () => {
    const { world, lamp, mouth, cut, root, at, pass } = cave()
    for (const dx of [-6000, 0, 6000]) {
      const id = 'cut' + dx
      const shift = <T extends { x: number; y: number }>(p: T) => ({ ...p, x: p.x + dx, y: p.y - 11000 })
      world.excavations!.push({ ...cut, id, polygonMm: cut.polygonMm.map(shift) })
      world.lights.push({ ...lamp, id: 'lamp' + dx, spaceId: id, positionMm: shift(lamp.positionMm), intensity: dx ? 8 : .1 })
      root.userData[A4_PORTAL_USERDATA_KEY].push({ ...mouth, id: 'mouth' + dx, spaceId: id, centerMm: shift(mouth.centerMm) })
    }
    const p = pass()
    const depths = (lamps: number) => {
      const table = p.update(at(100), 'balanced', cal, lamps)
      expect(table.swPortalCount).toBe(3)
      return [2, 18, 34].map(i => table.swPortalData[i])
    }
    expect(depths(1)).toContain(20)
    expect(depths(1000)).toEqual([9, 9, 9])
  })

  it('reweights visible power and color per source, rejecting shallow, exterior and out-of-cavity lights', () => {
    const { world, lamp, at, xy, pass } = cave()
    const data = () => pass().update(at(12000), 'high', cal, 1).swPortalData as Float32Array
    const original = data()
    for (const [z, u, v] of [[-480, 0, 0], [500, 0, 0], [-1500, 2200, 0], [-1500, 0, 2200], [-1500, 0, -2200]]) {
      world.lights.push({ ...lamp, id: String(world.lights.length), positionMm: xy(z, u),
        elevationMm: at(z, u, v).elevationMm, color: '#ff0000', intensity: 100 })
    }
    expect(data()).toEqual(original)
    world.lights.push({ ...lamp, id: 'half-recess', positionMm: xy(-740), color: '#ff0000' })
    const mixed = data()
    const deep = 8 / (1 + 2 * (1600 / 8000) ** 2)
    const partial = .5 * 8 / (1 + 2 * (740 / 8000) ** 2)
    expect(mixed[11]).toBeCloseTo(1 - Math.exp(-(deep + partial) / 13), 6)
    expect(mixed[9]).toBeCloseTo(original[9] * deep / (deep + partial), 6)
  })

  it('requires a matching public ceiling for unassigned emitters', () => {
    const { world, lamp, at, pass } = cave()
    delete lamp.spaceId
    expect(pass().update(at(12000), 'high', cal, 10).swPortalCount).toBe(0)
    world.escarpments = [{ id: 'ledge', floorId: 'ground', visibility: 'public', highSide: 'left',
      guideMm: [{ x: 0, y: 19900 }, { x: 50000, y: 19900 }],
      stations: [0, 50000].map(distanceMm => ({ distanceMm, bottomElevationMm: 0, topElevationMm: 7200 })) }]
    expect(pass().update(at(12000), 'high', cal, 10).swPortalCount).toBe(1)
  })

  it('suppresses blocked and out-of-range cave sources beyond the isolated-sphere exclusion radius', () => {
    const { world, lamp, at, xy, pass } = cave()
    lamp.positionMm = xy(-5000)
    lamp.radiusMm = 1500
    expect(pass().update(at(12000), 'high', cal, 10).swPortalCount).toBe(1)
    world.walls = [{ ...wall, startMm: xy(-4000, -2500), endMm: xy(-4000, 2500), openings: [] }]
    expect(pass()['clusters']).toHaveLength(0)
    world.walls = []
    lamp.positionMm = xy(-7000)
    expect(pass().update(at(12000), 'high', cal, 10).swPortalCount).toBe(0)
    delete lamp.spaceId
    expect(pass().update(at(12000), 'high', cal, 10).swPortalCount).toBe(0)
    lamp.positionMm = xy(-7000, 6000)
    expect(pass().update(at(12000), 'high', cal, 10).swPortalData[15]).toBe(2)
  })

  it('keeps the original mask footprint while the camera shortens the effective reach', () => {
    const { world, at, xy, pass } = cave()
    world.privacyMasks.push({ id: 'edge', floorId: 'ground', preservePublicRooms: false,
      polygonMm: [xy(3300, 1400), xy(3300, 1500), xy(3400, 1500), xy(3400, 1400)] })
    expect(pass().update(at(1900), 'high', cal, 10).swPortalCount).toBe(0)
  })
})

describe('public analytic portal scattering', () => {
  it('clusters only illuminated sight openings and flips the outward normal away from the emitter', () => {
    const world = example()
    const pass = project(world)
    const table = pass.update(eye, 'high', cal, 1)
    expect(table.swPortalCount).toBe(1)
    const data = table.swPortalData as Float32Array
    expect(data.length).toBe(96)
    expect(data[0]).toBe(6)
    expect(data[1]).toBe(1.5)
    expect(data[2]).toBe(8)
    expect(data[5]).toBe(1)
    expect(data[7]).toBeCloseTo(3 * cal.portal.reachRatio)
    expect(data[8]).toBeGreaterThan(data[10])
    expect(data[11]).toBeGreaterThan(0)
    expect(data[14]).toBeCloseTo(cal.portal.spread)
    expect(data[15]).toBe(0)
    expect(data.slice(16).every(n => n === 0)).toBe(true)
    expect(pass.update(eye, 'high', cal, 0).swPortalCount).toBe(0)
    expect(data.every(n => n === 0)).toBe(true)
    world.lights = []
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('projects identical public data in either audience, including the fallback for hosts without publicScene', () => {
    const world = example()
    const baseline = project(world).update(eye, 'high', cal, 1)
    world.lights.push({ ...world.lights[0], id: 'hidden', intensity: 99, color: '#ff0000', visibility: 'gm' })
    world.walls[0].openings.push({ ...wall.openings[0], id: 'hidden-door', centerOffsetMm: 1800,
      secret: true, revealed: false, blocksSight: false })
    for (const audience of ['player', 'gm'] as const) {
      for (const supplied of [true, false]) {
        expect(project(world, audience, undefined, supplied).update(eye, 'high', cal, 1)).toEqual(baseline)
      }
    }
    world.lights[1].positionMm = { x: 1000, y: 1000 }
    world.walls[0].openings[1].centerOffsetMm = 2000
    expect(project(world, 'gm').update(eye, 'high', cal, 1)).toEqual(baseline)
    const pass = project(world)
    const table = pass.update(eye, 'high', cal, 1)
    const gm = filterSceneForAudience(world, 'gm')
    pass.project(gm.floors[0], { publicScene: { ...gm, audience: 'player' } }, new THREE.Group())
    expect(table.swPortalCount).toBe(0)
    expect(Array.from(table.swPortalData as Float32Array).every(v => !v)).toBe(true)
  })

  it('keeps a supported storey at its public foundation height when the host supplies prepared floors', () => {
    const world = example()
    world.floors.push({ id: 'upper', index: 1, elevationMm: 2000, name: '', boundsMm: world.floors[0].boundsMm,
      terrainDomain: 'none', surfaceHostFloorId: world.floors[0].id })
    world.walls[0].floorId = world.lights[0].floorId = 'upper'
    world.walls[0].elevationMm += 2000
    world.lights[0].elevationMm += 2000
    for (const audience of ['gm', 'player'] as const) {
      const scene = prepareSpatialScene(filterSceneForAudience(world, audience))
      const pass = new PortalScattering()
      pass.project(scene.floors[1], { spatial: { scene, composition: 'world' } }, new THREE.Group())
      const table = pass.update(eye, 'high', cal, 1)
      expect(table.swPortalCount).toBe(1)
      expect(table.swPortalData[1]).toBe(1.5)
    }
  })

  it.each([7000, 10000])('blocks source and camera legs independently at %i mm', y => {
    const world = example()
    world.walls.push({ ...wall, id: 'blocker', startMm: { x: 0, y }, endMm: { x: 12000, y }, openings: [] })
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('passes light through a public window that blocks movement, but never through its shutter or a hidden lamp layer', () => {
    const world = example()
    const window = world.walls[0].openings[0]
    window.kind = 'window'
    window.style = undefined
    window.state = 'closed'
    const visible = project(world).update(eye, 'high', cal, 1)
    expect(visible.swPortalCount).toBe(1)
    expect(visible.swPortalData[15]).toBe(1)
    window.style = 'shuttered'
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    window.style = undefined
    world.layers = [{ id: 'lights', name: 'Lights', order: 0, visible: false, locked: false }]
    world.lights[0].layerId = 'lights'
    for (const audience of ['gm', 'player'] as const) {
      // Core removes editor layer references from the player view. Exercise
      // the renderer contract for hosts that supply layer visibility on it.
      const scene = filterSceneForAudience(world, audience)
      const floor = scene.floors[0]
      floor.layers = world.layers
      floor.lights[0].layerId = 'lights'
      const pass = new PortalScattering()
      pass.project(floor, { spatial: { scene, composition: 'world' } }, new THREE.Group())
      expect(pass.update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    }
  })

  it('restricts self-exclusion to the small emitting fixture, retaining unrelated blockers', () => {
    const world = example()
    world.props = [{ id: 'fixture', name: '', category: 'lantern', layer: 'object', floorId: 'ground', visibility: 'public',
      positionMm: { ...world.lights[0].positionMm }, sizeMm: { width: 450, depth: 450, height: 700 },
      rotationDeg: 0, elevationMm: 1100 }]
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(1)
    world.props.push({ ...world.props[0], id: 'unrelated', category: 'trestle-table' })
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    world.props.pop()
    world.lights = []
    world.props[0].glow = { color: '#ffbd75', radiusMm: 4000, intensity: 6, flicker: 0 }
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(1)
    world.props[0].glow = null
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('keeps public light in a mask hole and ignores emitters in the covered height interval', () => {
    const world = example()
    world.privacyMasks = [{ id: 'volume', floorId: 'ground', preservePublicRooms: false, bottomElevationMm: 1200,
      topElevationMm: 1800, polygonMm: [{ x: 5600, y: 5600 }, { x: 6500, y: 5600 }, { x: 6500, y: 6500 }, { x: 5600, y: 6500 }] }]
    for (const audience of ['gm', 'player'] as const) {
      expect(project(world, audience, undefined, false).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    }
    world.privacyMasks = []
    const scene = filterSceneForAudience(world, 'player')
    const floor = scene.floors[0]
    const outerMm = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 15500 }, { x: 0, y: 15500 }]
    const hole = [{ x: 1000, y: 1000 }, { x: 1000, y: 15000 }, { x: 11000, y: 15000 }, { x: 11000, y: 1000 }]
    floor.privacyMasks = [{ id: 'cover', floorId: floor.floor.id, outerMm, holesMm: [hole] }]
    const pass = new PortalScattering()
    pass.project(floor, {}, new THREE.Group())
    expect(pass.update(eye, 'high', cal, 1).swPortalCount).toBe(1)
  })

  it('rejects crossing a thin sealed shell even when both endpoints are dry, and rejects underwater cameras', () => {
    const world = example()
    world.enclosures = [{ id: 'shell', visibility: 'public', floorId: 'ground', centerMm: { x: 6000, y: 10000 },
      shape: { kind: 'glass-pavilion', widthMm: 4500, depthMm: 400, heightMm: 3500 },
      frame: 'minimal', sealMedium: true, baseElevationMm: 0, rotationDeg: 0 }]
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    world.enclosures[0].centerMm.y = 7000
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
    world.enclosures = []
    world.environment.globalWaterLevelMm = 1450
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('rejects a narrow protected sliver in the plume even when it misses every centerline probe', () => {
    const world = example()
    world.privacyMasks.push({ id: 'mask', floorId: 'ground', preservePublicRooms: false,
      polygonMm: [{ x: 6920, y: 8200 }, { x: 7080, y: 8200 }, { x: 7080, y: 8600 }, { x: 6920, y: 8600 }] })
    expect(project(world).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('prefers a public unframed excavation over a nested wall and drops the mounted record on projection replacement', () => {
    const world = example()
    world.excavations = [{ id: 'arch', floorId: 'ground', terrainFloorId: 'ground', visibility: 'public', entranceFrame: 'none',
      bottomElevationMm: 0, clearHeightMm: 3000, polygonMm: [{ x: 4000, y: 4000 }, { x: 8000, y: 4000 },
        { x: 8000, y: 9000 }, { x: 4000, y: 9000 }] }]
    world.lights[0].spaceId = 'arch'
    const mouth: PortalApertureV3 = { id: 'mouth', floorId: 'ground', sourceKind: 'excavation', spaceId: 'arch',
      shape: 'arch', outward: { x: 0, y: 1 }, centerMm: { x: 6000, y: 9000, elevationMm: 1500 },
      halfWidthMm: 1900, halfHeightMm: 1500, sillElevationMm: 0, archFraction: .25 }
    const root = new THREE.Group()
    root.userData[A4_PORTAL_USERDATA_KEY] = [mouth]
    const table = project(world, 'gm', root).update(eye, 'high', cal, 1)
    expect(table.swPortalCount).toBe(1)
    expect(table.swPortalData[2]).toBe(9)
    world.excavations[0].visibility = 'gm'
    expect(project(world, 'gm', root).update(eye, 'high', cal, 1).swPortalCount).toBe(0)
  })

  it('limits isolated warm lights to six or three compact spheres and clears unused records', () => {
    const world = example()
    world.walls = []
    world.lights = Array.from({ length: 10 }, (_, i) => ({ ...world.lights[0], id: String(i),
      positionMm: { x: 1000 + i * 1200, y: 5000 } }))
    const pass = project(world)
    const table = pass.update(eye, 'high', cal, 1)
    expect(table.swPortalCount).toBe(6)
    expect(table.swPortalData[15]).toBe(2)
    expect(pass.update(eye, 'balanced', cal, 1).swPortalCount).toBe(3)
    expect((table.swPortalData as Float32Array).slice(48).every(v => !v)).toBe(true)
    expect(portalShader).toContain('leave = min(leave, stop)')
    expect(portalShader).toContain('exp(-2.4 * d / reach)')
    expect(portalShader).toContain('swExteriorAir(p)')
    expect(mediumOptics).not.toContain('swPortalData')
  })
})
