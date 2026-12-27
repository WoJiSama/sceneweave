import { expect, it } from 'vitest'
import { createBlankWorld, escarpmentCourses, filterSceneForAudience, pointInPolygonMm, type EscarpmentV2, type WorldPointMm } from '@sceneweave/core'
import { escarpmentPanels } from './escarpment.js'
import { cliffRootAttached, compileGeology } from './geology.js'
import { compileSpatialQuery } from './spatial-query.js'
import { rockVertexIndex } from './excavation-weld.js'
import { createTerrainProvider } from './provider.js'

const p = (x: number, y: number) => ({ x, y })
const q = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
const rect = (x: number, y: number, r: number, b: number) => [p(x, y), p(r, y), p(r, b), p(x, b)]

function fixture(d: number, change?: (doc: ReturnType<typeof createBlankWorld>, cliff: EscarpmentV2) => void) {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  const floorId = doc.floors[0].id
  const cliff: EscarpmentV2 = {
    id: 'ridge', floorId, guideMm: [p(0, 12000), p(32000, 12000)], visibility: 'public', highSide: 'left',
    stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 10000, overhangMm: d }],
  }
  doc.escarpments = [cliff]
  doc.relations = { enabled: false, spatialVersion: 2 }
  change?.(doc, cliff)
  const scene = filterSceneForAudience(doc, 'gm')
  const geology = compileGeology(scene), query = compileSpatialQuery(scene)
  return { doc, cliff, floorId, scene, geology, query }
}

function shellEdges({ geology, cliff }: ReturnType<typeof fixture>) {
  const ids = rockVertexIndex(), edges = new Map<string, { n: number; direction: number; a: WorldPointMm; b: WorldPointMm }>()
  for (const tile of geology.tiles(cliff.floorId)) for (const { a, b, c } of tile.facets) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (u.x === v.x && (u.x === 0 || u.x === 32000) || u.y === v.y && (u.y === 0 || u.y === 24000)) continue
      const x = ids(u), y = ids(v), key = Math.min(x, y) + '/' + Math.max(x, y)
      const pair = edges.get(key) ?? { n: 0, direction: 0, a: u, b: v }
      pair.n++
      pair.direction += Math.sign(x - y)
      edges.set(key, pair)
    }
  }
  expect([...edges.values()].filter(e => e.n !== 2 || e.direction).slice(0, 3)).toEqual([])
}

function facesOf(cliff: EscarpmentV2) {
  return escarpmentPanels([cliff], () => 0).panels.map(p => p.face)
}

it('keeps flank contacts strictly inside both the cliff and the excavated solid', () => {
  const { doc, floorId, cliff } = fixture(800, (doc, c) => {
    doc.excavations = [{ id: 'arch', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
      polygonMm: rect(9000, 8000, 15000, 16000), bottomElevationMm: 2000, clearHeightMm: 4300,
      ceiling: { kind: 'arch', riseMm: 1800, axisDeg: 90 } }]
  })
  for (const audience of ['gm', 'player'] as const) {
    const geology = compileGeology(filterSceneForAudience(doc, audience))
    let attached = 0, excavated = 0
    for (const x of [8999, 9000, 12000, 15000, 15001]) for (const y of [11000, 12000, 12300, 12800]) {
      const host = geology.terrainIntervalsAt(floorId, p(x, y), 'host')
      const spans = geology.terrainIntervalsAt(floorId, p(x, y), 'excavated')
      for (const z of [1999.5, 2000, 5200, 6300, 8100, 9999, 10000]) {
        const original = host.some(s => (s.topCliffId === cliff.id || s.bottomCliffId === cliff.id) &&
          s.bottomElevationMm < z && z < s.topElevationMm)
        const remains = spans.some(s => s.bottomElevationMm < z && z < s.topElevationMm)
        if (original && remains) attached++
        if (original && !remains) excavated++
        expect(cliffRootAttached(geology, floorId, cliff.id, q(x, y, z))).toBe(original && remains)
        expect(cliffRootAttached(geology, floorId, 'another', q(x, y, z))).toBe(false)
      }
    }
    expect(attached).toBeGreaterThan(0)
    expect(excavated).toBeGreaterThan(0)
  }
})

it('displaces seeded vertical rock only within the envelope and preserves exact unseeded profiles', () => {
  const f = fixture(0, (_, c) => { c.seed = 0 })
  const faces = facesOf(f.cliff)
  const points = faces.filter(f => f.kind === 'rock').flatMap(f => [f.a, f.b, f.c])
  expect(points.some(p => Math.abs(p.y - 12000) > 80)).toBe(true)
  expect(points.every(p => Math.abs(p.y - 12000) <= 220)).toBe(true)
  expect(points.filter(p => [0, 10000].includes(p.elevationMm) || !p.x || p.x === 32000).every(p => p.y === 12000)).toBe(true)
  expect(facesOf({ ...f.cliff, id: 'renamed' }).map(f => f.a)).toEqual(faces.map(f => f.a))
  expect(facesOf({ ...f.cliff, seed: 1 })).not.toEqual(faces)
  const exact = facesOf({ ...f.cliff, seed: undefined }).filter(f => f.kind === 'rock')
  expect(exact.flatMap(f => [f.a, f.b, f.c]).every(p => p.y === 12000)).toBe(true)
  expect(new Set(exact.flatMap(f => [f.a, f.b, f.c]).map(p => p.elevationMm))).toEqual(new Set([0, 1200, 3600, 5000, 7400, 9100, 10000]))
  shellEdges(f)
})

it('inserts cleavage inside every dense control span while keeping the foot, crest, ends and unseeded section fixed', () => {
  const distances = [0, 1600, 4600, 8600, 13200, 15800, 21000, 25000, 29000, 32000]
  const f = fixture(0, (_, cliff) => {
    cliff.seed = 21
    cliff.stations = distances.map(distanceMm => ({ distanceMm, bottomElevationMm: 0, topElevationMm: 39000 }))
  })
  const vertices = (cliff: EscarpmentV2) => facesOf(cliff).filter(f => f.kind === 'rock').flatMap(f => [f.a, f.b, f.c])
  const rock = vertices(f.cliff)
  for (const [i, x] of distances.slice(1).entries()) {
    const inside = rock.filter(v => v.x > distances[i] && v.x < x)
    expect(inside.some(v => Math.abs(v.y - 12000) > 60), String(x)).toBe(true)
    expect(inside.some(v => v.elevationMm !== 0 && v.elevationMm !== 39000)).toBe(true)
  }
  expect(rock.filter(p => p.elevationMm === 0 || p.elevationMm === 39000 || distances.includes(p.x))
    .every(p => p.y === 12000)).toBe(true)
  expect(rock.some(v => Math.abs(v.y - 12000) > 300)).toBe(true)
  const exact = vertices({ ...f.cliff, seed: undefined })
  expect(exact.every(p => p.y === 12000)).toBe(true)
  expect(exact.every(p => p.x <= 15800 || p.x >= 21000 || p.x === 18400)).toBe(true)
  shellEdges(f)
})

it('carves a welded recess under a protected deck without changing the arch, control rails or collision face', () => {
  const controls = [0, 9000, 15300, 21000, 32000]
  const f = fixture(0, (doc, c) => {
    c.seed = 21
    c.stations = controls.map(distanceMm => ({ distanceMm, bottomElevationMm: 0, topElevationMm: 40000 }))
    doc.excavations = [{ id: 'portal', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
      polygonMm: rect(9300, 8000, 21300, 16000), bottomElevationMm: 3000, clearHeightMm: 8200,
      ceiling: { kind: 'arch', riseMm: 3000, axisDeg: 90 } }]
    doc.floors.push({ ...doc.floors[0], id: 'upper', terrainDomain: 'none', elevationMm: 15000, index: 1 })
    doc.props = [{ id: 'deck', floorId: 'upper', name: 'Cantilever', category: 'generic', positionMm: p(15300, 12000),
      elevationMm: 15000, rotationDeg: 0, sizeMm: { width: 16000, depth: 9000, height: 9500 },
      visibility: 'public', layer: 'object', isDecoration: true }]
  })
  const wall = facesOf(f.cliff).filter(face => face.kind === 'rock').flatMap(face => [face.a, face.b, face.c])
  expect(wall.filter(v => controls.some(x => Math.abs(v.x - x) < .01) || !v.elevationMm || v.elevationMm === 40000)
    .every(v => v.y === 12000)).toBe(true)
  const recess = wall.filter(v => v.x > 9300 && v.x < 21300 && v.elevationMm > 15000 && v.elevationMm < 24500)
    .sort((a, b) => a.y - b.y)[0]
  expect(12000 - recess.y).toBeGreaterThan(350)
  expect(12000 - recess.y).toBeLessThanOrEqual(650)
  const from = q(recess.x, 15000, recess.elevationMm), to = q(recess.x, 9000, recess.elevationMm)
  const check = () => {
    expect(f.geology.traceSegment(from, to)?.pointMm.y).toBeCloseTo(recess.y, 4)
    expect(f.query.traceSegment(from, to, 'movement')?.pointMm.y).toBeCloseTo(recess.y, 4)
    expect(f.query.ceilingAbove(q(15300, 11000, 5000))?.pointMm.elevationMm).toBeCloseTo(14200)
    expect(f.query.traceSegment(q(15300, 14500, 6500), q(15300, 8500, 6500), 'movement')).toBeUndefined()
  }
  check()
  shellEdges(f)
  check()
})

it('keeps high courses rock and welds multiple suspended intervals through a short ledge and arch', () => {
  const f = fixture(0, (doc, c) => {
    c.seed = 19
    c.stations[0].topElevationMm = 42000
    doc.excavations = [{ id: 'gallery', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
      polygonMm: rect(5261, 10560, 26643, 15030), bottomElevationMm: 12340, clearHeightMm: 10500,
      ceiling: { kind: 'arch', axisDeg: 90, riseMm: 2200 } }]
  })
  const faces = facesOf(f.cliff)
  expect(faces.some(f => f.kind === 'rock' && f.a.elevationMm > 35000)).toBe(true)
  expect(faces.filter(f => f.kind === 'ground').every(({ a, b, c }) =>
    [a, b, c].every(v => v.elevationMm === 42000 || !v.elevationMm))).toBe(true)
  let intervals = 0, probe = p(0, 0)
  for (let x = 1001; x < 32000; x += 711) for (let y = 11501; y <= 12500; y += 47) {
    const spans = f.geology.terrainIntervalsAt(f.floorId, p(x, y), 'excavated')
    if (spans.length > intervals) { intervals = spans.length; probe = p(x, y) }
  }
  expect(intervals).toBeGreaterThanOrEqual(3)
  const check = () => {
    const spans = f.geology.terrainIntervalsAt(f.floorId, probe, 'excavated')
    for (const [i, span] of spans.entries()) {
      if (!i) continue
      const from = { ...probe, elevationMm: (span.bottomElevationMm + spans[i - 1].topElevationMm) / 2 }
      const hit = f.geology.traceSegment(from, { ...probe, elevationMm: span.topElevationMm })
      expect(hit?.pointMm.elevationMm).toBeCloseTo(span.bottomElevationMm, 4)
      expect(f.query.supportBelow(from)?.pointMm.elevationMm).toBeCloseTo(spans[i - 1].topElevationMm, 4)
    }
  }
  check()
  expect(f.geology.section(f.floorId, 16500).length).toBeGreaterThan(0)
  shellEdges(f)
  check()
})

it('reproduces 200 different seeded walls with bounded sparse short steps and ordered main courses', () => {
  const c = fixture(0).cliff
  const height = 39000, count = escarpmentCourses(height)
  c.stations[0].topElevationMm = height
  let steps = 0, eligible = 0
  const shapes = new Set<string>()
  for (let seed = 0; seed < 200; seed++) {
    const rock = facesOf({ ...c, seed }).filter(f => f.kind === 'rock')
    const columns = new Map<number, Set<WorldPointMm>>()
    for (const f of rock) for (const p of [f.a, f.b, f.c]) {
      if (!columns.has(p.x)) columns.set(p.x, new Set())
      columns.get(p.x)!.add(p)
    }
    const rows = [...columns.values()].map(row => [...row].sort((a, b) => a.elevationMm - b.elevationMm))
    const signature = (faces: typeof rock) => faces.map(f => f.c.y + '/' + f.c.elevationMm).join(',')
    const shape = signature(rock)
    expect(signature(facesOf({ ...c, seed }).filter(f => f.kind === 'rock'))).toBe(shape)
    shapes.add(shape)
    for (let i = 1; i + 1 < rows.length; i++) {
      const row = rows[i]
      const span = Math.min(row[0].x - rows[i - 1][0].x, rows[i + 1][0].x - row[0].x)
      expect(row.every(v => Math.abs(v.y - 12000) <= Math.min(650, .14 * span))).toBe(true)
      const main = [0]
      for (let k = 1; k < row.length; k++) {
        const dz = Math.round(row[k].elevationMm - row[k - 1].elevationMm)
        if (dz > 1100) main.push(Math.round(row[k].elevationMm))
        else {
          const run = Math.abs(row[k].y - row[k - 1].y)
          expect(dz >= 450 && run >= 180 && run <= 550).toBe(true)
          steps++
        }
      }
      eligible += count - 1
      expect(main).toHaveLength(count + 1)
      const intervals = main.slice(1).map((z, j) => z - main[j])
      expect(intervals.every(dz => dz >= 2500 && dz <= 6000)).toBe(true)
      expect(new Set(intervals).size).toBeGreaterThan(1)
    }
  }
  expect(shapes.size).toBe(200)
  expect(steps / eligible).toBeGreaterThanOrEqual(.15)
  expect(steps / eligible).toBeLessThanOrEqual(.25)
})

it('keeps a seeded transition from vertical to recessed overhang closed at both open ends', () => {
  const f = fixture(0, (_, c) => {
    c.seed = 99
    c.guideMm = [p(2851, 12000), p(29651, 12000)]
    c.stations.push({ ...c.stations[0], distanceMm: 14000 }, { ...c.stations[0], distanceMm: 26800,
      topElevationMm: 18300, overhangMm: 4200, recessMm: 1200 })
  })
  expect(f.geology.traceSegment(q(16851, 18000, 5000), q(16851, 6000, 5000))?.pointMm.y).toBeCloseTo(12000)
  shellEdges(f)
})

it.each(['left', 'right'] as const)('welds a closed seeded escarpment with the high side on the %s', highSide => {
  const f = fixture(0, (_, c) => {
    c.closed = true
    c.highSide = highSide
    c.seed = 721
    c.guideMm = rect(4200, 6900, 27900, 17000)
    c.stations[0].distanceMm = 8200
  })
  shellEdges(f)
})

it('backs off only the courses intersecting a steep host shoulder', () => {
  const cliff = fixture(0).cliff
  cliff.seed = 7
  const rows = (height: number) => {
    const { panels } = escarpmentPanels([cliff], p => p.y > 12000 && p.x < 16000 ? height : 0)
    const points = panels.filter(p => p.face.kind === 'rock').flatMap(({ face: f }) => [f.a, f.b, f.c])
    const peak = Math.max(...points.filter(p => p.x < 16000).map(p => p.y - 12000))
    const far = new Set(points.filter(p => p.x > 22000).map(p => p.x + '/' + p.y + '/' + p.elevationMm))
    return { peak, far }
  }
  const original = rows(0)
  expect(original.peak).toBeGreaterThan(180)
  expect(rows(80000).peak).toBe(Math.round(original.peak / 2))
  expect(rows(165000).peak).toBe(Math.round(original.peak / 4))
  expect(rows(600000)).toEqual({ peak: 0, far: original.far })
})

it('keeps inclined grid projections welded when a tunnel cuts several joints', () => {
  for (const seed of [1, 2, 3, 5, 8, 13]) {
    const f = fixture(0, (doc, c) => {
      c.seed = seed
      c.highSide = seed % 2 ? 'left' : 'right'
      c.guideMm = [p(2321, 7551), p(28501, 14220)]
      c.stations[0].topElevationMm = 35000
      doc.excavations = [{ id: 'mine', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
        polygonMm: rect(8345, 8840, 21251, 13500), bottomElevationMm: 12650, clearHeightMm: 10500,
        ceiling: { kind: 'arch', axisDeg: 88, riseMm: 2200 } }]
    })
    shellEdges(f)
  }
})

it('welds neighbouring portals ending on the vertical station of a variable-height wall', () => {
  const f = fixture(0, (doc, c) => {
    c.seed = 8342
    c.stations[0].topElevationMm = 4500
    c.stations.push({ ...c.stations[0], distanceMm: 16000, topElevationMm: 28000 },
      { ...c.stations[0], distanceMm: 32000, topElevationMm: 39000, overhangMm: 3100, recessMm: 700 })
    const wall = { floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public' as const }
    doc.excavations = [
      { ...wall, id: 'west', polygonMm: rect(7000, 10300, 16000, 14800), bottomElevationMm: 5780, clearHeightMm: 7200,
        ceiling: { kind: 'arch', axisDeg: 90, riseMm: 1450 } },
      { ...wall, id: 'east', polygonMm: rect(16000, 9800, 25000, 17800), bottomElevationMm: 7250, clearHeightMm: 4300 },
    ]
  })
  shellEdges(f)
})

it('keeps a bent wall intact across separate tile windows', () => {
  for (const seed of [3, 4]) {
    const f = fixture(0, (doc, c) => {
      c.seed = seed
      c.guideMm = [p(2312, 11340), p(11781, 10331), p(19483, 14369), p(28742, 15013)]
      c.highSide = seed % 2 ? 'left' : 'right'
      c.stations[0].topElevationMm = 36000
      c.stations.push({ ...c.stations[0], distanceMm: 14400 }, { ...c.stations[0], distanceMm: 26000,
        overhangMm: 2800, recessMm: 1350 })
      doc.excavations = [{ id: 'tunnel', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
        polygonMm: rect(12200, 8000, 23100, 17280), bottomElevationMm: 12000, clearHeightMm: 8000,
        ceiling: { kind: 'arch', axisDeg: 82, riseMm: 1400 } }]
    })
    shellEdges(f)
  }
})

it('G01 vertical sections, oblique rays, and a wall exactly on a cell edge', () => {
  const f = fixture(0)
  const ray = () => f.geology.traceSegment(q(14503, 21031, 3610), q(18391, 8097, 4640))
  expect(ray()?.pointMm.y).toBeCloseTo(12000, 6)
  expect(ray()?.normal.y).toBeCloseTo(1)
  expect(f.geology.section(f.floorId, 5920).some(([a, b]) => a.y === 12000 && b.y === 12000)).toBe(true)
  shellEdges(f)
  expect(ray()?.pointMm.y).toBeCloseTo(12000, 6)
})

it('G02 65° overhang has separate support, ceiling, skyline and long-range ray hits', () => {
  const f = fixture(4663), at = q(12305, 14000, 2134)
  const z = 10000 * 2000 / 4663
  expect(f.query.solidIntervalsAt(at)).toHaveLength(2)
  expect(f.query.supportBelow(at)?.pointMm.elevationMm).toBe(0)
  expect(f.query.ceilingAbove(at)?.pointMm.elevationMm).toBeCloseTo(z)
  expect(f.query.ceilingAbove(at)?.normal.z).toBeCloseTo(-Math.cos(65 * Math.PI / 180), 4)
  expect(f.geology.terrainSurfaceAt(f.floorId, at)?.pointMm.elevationMm).toBe(10000)
  const ray = () => f.query.traceSegment(at, { ...at, elevationMm: 20000 }, 'movement')
  expect(ray()?.pointMm.elevationMm).toBeCloseTo(z)
  shellEdges(f)
  expect(ray()?.pointMm.elevationMm).toBeCloseTo(z)
})

it('G03 120° receding cliff provides one sloping support with a real normal', () => {
  const f = fixture(-5774)
  const ground = f.query.supportBelow(q(18913, 9113, 11000))!
  expect(ground.pointMm.elevationMm).toBeCloseTo(5000)
  expect(ground.normal.z).toBeCloseTo(.5, 4)
  shellEdges(f)
})

it('G04 one continuous strip crosses 90° and a recessed station without cracks', () => {
  const f = fixture(-2333, (_, c) => {
    const s = c.stations[0]
    c.stations.push({ ...s, distanceMm: 16000, overhangMm: 0 },
      { ...s, distanceMm: 32000, overhangMm: 3880, recessMm: 1600 })
  })
  const cross = (x: number) => f.geology.traceSegment(q(x, 22000, 5000), q(x, 8000, 5000))!.pointMm.y
  expect(cross(16000)).toBeCloseTo(12000)
  expect(cross(16001) - cross(15999)).toBeLessThan(5)
  expect(cross(30000)).toBeGreaterThan(12000)
  shellEdges(f)
})

it('G05 an arch subtracts only its overlap with the suspended interval', () => {
  const f = fixture(4000, (doc, c) => {
    doc.excavations = [{ id: 'arch', floorId: c.floorId, terrainFloorId: c.floorId, visibility: 'public',
      polygonMm: rect(13151, 9897, 18849, 17901), bottomElevationMm: 4500, clearHeightMm: 2400,
      ceiling: { kind: 'arch', axisDeg: 90, riseMm: 1200 } }]
  })
  const at = q(16000, 13000, 5000)
  expect(f.query.solidIntervalsAt(at)).toHaveLength(3)
  expect(f.query.ceilingAbove(at)?.pointMm.elevationMm).toBeCloseTo(8100)
  expect(f.query.supportBelow(at)?.pointMm.elevationMm).toBe(4500)
  expect(f.geology.traceSegment(q(16000, 20000, 5000), q(16000, 9000, 5000))?.pointMm.y).toBeCloseTo(9897)
  shellEdges(f)
})

it('G06 ground attachments select lower support under a lip and keep a picked upper level', () => {
  const f = fixture(4100)
  const point = p(14503, 14400)
  expect(f.geology.groundAt(f.floorId, point)).toBe(0)
  expect(f.geology.groundAt(f.floorId, point, undefined, 10000)).toBe(10000)
  expect(createTerrainProvider(f.scene.floors[0]).getGroundHeightAt(14.503, 14.4)).toBe(0)
  expect(f.query.supportBelow({ ...point, elevationMm: 1750 })?.pointMm.elevationMm).toBe(0)
})

it('G07 the sea meets an overhang along the actual height section', () => {
  const f = fixture(4000, doc => { doc.environment.globalWaterLevelMm = 5000 })
  expect(f.query.mediumAt(q(12031, 14100, 4900))).toBe('water')
  expect(f.query.mediumAt(q(12031, 13900, 4900))).toBe('solid')
  expect(f.query.mediumAt(q(12031, 14500, 6000))).toBe('air')
  expect(f.geology.section(f.floorId, 5000).some(([a, b]) => a.y === 14000 && b.y === 14000)).toBe(true)
})

it.each([0, 3000, -2500])('preserves vertical and sloping cliff crossings around course edges (%i mm overhang)', overhang => {
  const { geology, floorId } = fixture(overhang)
  for (const level of [1199, 1200, 1201, 5000, 9100]) {
    const crossing = 12000 + overhang * level / 10000
    const slice = geology.solidSlice(floorId, level, 'surface')
    expect(slice).toHaveLength(1)
    const [edge] = slice[0]
    expect(Math.max(...edge.map(([, y]) => y))).toBeCloseTo(crossing, 5)
    const y = Math.round(crossing)
    expect(geology.section(floorId, level)).toContainEqual([p(32000, y), p(0, y)])
  }
})

it('keeps whole-cell compression consistent with the rock columns under folded ledges', () => {
  const { geology, floorId } = fixture(3500, (doc, cliff) => {
    cliff.seed = 13
    doc.excavations = [{ id: 'portal', floorId: cliff.floorId, terrainFloorId: cliff.floorId, visibility: 'public',
      polygonMm: rect(9400, 8000, 21200, 15800), bottomElevationMm: 2700, clearHeightMm: 3900 }]
  })
  expect(geology.solidSlice(floorId, 10001, 'surface')).toEqual([])
  for (const level of [-1, 0, 4021, 9440, 10000]) {
    const polygons = geology.solidSlice(floorId, level).map(poly => poly.map(ring => ring.map(([x, y]) => p(x, y))))
    for (let x = 257; x < 32000; x += 1349) for (let y = 6617; y < 18000; y += 383) {
      const q = p(x, y)
      const inside = polygons.some(([outer, ...holes]) => pointInPolygonMm(q, outer) && !holes.some(hole => pointInPolygonMm(q, hole)))
      const solid = geology.terrainIntervalsAt(floorId, q, 'excavated')
        .some(span => span.bottomElevationMm <= level && span.topElevationMm >= level)
      expect(inside, JSON.stringify([level, x, y])).toBe(solid)
    }
  }
})

function island(privateRock: boolean) {
  return fixture(3000, (doc, c) => {
    doc.floors.push({ ...doc.floors[0], id: 'upper', elevationMm: 18000, index: 1, terrainDomain: 'patches' })
    c.floorId = 'upper'
    c.spaceId = 'sky-rock'
    c.guideMm = [p(5000, 12000), p(27000, 12000)]
    c.stations[0].bottomElevationMm += 18000
    c.stations[0].topElevationMm += 18000
    if (privateRock) c.visibility = 'gm'
    doc.terrainAreas.push({ id: 'sky-rock', floorId: 'upper', kind: 'ground', material: 'ground-rock', elevationMm: 18000,
      visibility: c.visibility, priority: 1, polygonMm: rect(2500, 2500, 29500, 12500),
      groundSupport: { mode: 'floating', depthMm: 6200, shell: 'contour' } })
  })
}

it('G11 a cliff can project beyond the rim of a finite sculpted island', () => {
  const f = island(false)
  expect(f.geology.terrainIntervalsAt('upper', p(15000, 12300), 'host')).toHaveLength(2)
  const at = q(15000, 13500, 19000)
  expect(f.geology.terrainIntervalsAt('upper', at, 'excavated')).toMatchObject([{ bottomElevationMm: 23000, topElevationMm: 28000 }])
  expect(f.query.ceilingAbove(at)?.pointMm.elevationMm).toBe(23000)
  expect(f.geology.section('upper', 24000).some(([a, b]) => a.y === 13800 && b.y === 13800)).toBe(true)
  shellEdges(f)
})

it('G12 private rock leaves no projection, ray, support, outline or exported mesh in the player scene', () => {
  const { doc, query } = island(true)
  const at = q(15000, 12300, 31000)
  expect(query.supportBelow(at)?.pointMm.elevationMm).toBe(28000)
  const scene = filterSceneForAudience(doc, 'player'), geology = compileGeology(scene)
  expect(JSON.stringify(scene)).not.toMatch(/ridge|sky-rock/)
  expect(geology.patchOutlines('upper')).toEqual([])
  expect(geology.section('upper', 25600)).toEqual([])
  expect([...geology.tiles('upper')].flatMap(t => t.facets)).toHaveLength(0)
  expect(compileSpatialQuery(scene).traceSegment(at, { ...at, elevationMm: 500 }, 'movement')).toBeUndefined()
})
