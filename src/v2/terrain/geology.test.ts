import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, excavationTopMm, filterSceneForAudience, filterWorldForAudience, pointInPolygonMm, WorldStore, type AudienceSceneV2, type PointMm,
  type RoomV2, type SpatialQueryV2, type TerrainAreaV2, type TerrainExcavationV2, type WorldPointMm, type WorldViewV2,
} from '@sceneweave/core'
import { compileGeology, deriveSpills, createTerrainProvider, encodeHeightfieldRle, geologyForView, resolveSupportedFloors,
  type GeologyFacetV2, type GeologyV2 } from './index.js'
import { prepareHost } from './excavation.js'
import { appendCell, tileExtents } from './excavation-mesh.js'
import { clearanceCeiling, slopeGroundSampler } from './geology.js'

const p = (x: number, y: number) => ({ x, y })
const pos = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
const rect = (left: number, top: number, right: number, bottom: number) =>
  [p(left, top), p(right, top), p(right, bottom), p(left, bottom)]
const bounds = { x: 0, y: 0, width: 12000, height: 10000 }
const mid = p(6000, 5000)

function view(id: string, elevationMm: number, domain: 'continuous' | 'patches' | 'none' = 'continuous'): WorldViewV2 {
  const base = filterWorldForAudience(createBlankWorld({ widthMm: bounds.width, heightMm: bounds.height }), 'gm')
  const floor = { ...base.floor, id, terrainDomain: domain, elevationMm, boundsMm: bounds }
  return { ...base, sourceId: 'geology', boundsMm: bounds, floor, terrainAreas: [] }
}

function scene(floors: WorldViewV2[], excavations: TerrainExcavationV2[] = []): AudienceSceneV2 {
  return { floors, sourceId: 'geology', audience: floors[0].audience, environment: floors[0].environment, excavations,
    enclosures: [], privacyVolumes: [], cameraViewpoints: [] }
}

function cavity(id: string, extras: Partial<TerrainExcavationV2> = {}): TerrainExcavationV2 {
  return { id, floorId: 'mountain', terrainFloorId: 'mountain', visibility: 'public',
    polygonMm: rect(2300, 1700, 9700, 6900), bottomElevationMm: 1000, clearHeightMm: 2400,
    ceiling: { kind: 'arch', axisDeg: 0, riseMm: 1000 }, ...extras }
}

function field(v: WorldViewV2, height: (x: number, y: number) => number) {
  const cols = bounds.width / 1000 + 1, rows = bounds.height / 1000 + 1
  v.floor.heightfield = { originMm: p(0, 0), cellSizeMm: 1000, cols, rows,
    rleMm: encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) => height(i % cols, Math.floor(i / cols)))) }
}

it('samples the exact exposed slope, including the underside of a tunnel and a covered apron', () => {
  const ground = view('mountain', 6500)
  field(ground, (x, y) => x * 130 + y * 51)
  ground.escarpments = [{ id: 'ledge', floorId: 'mountain', visibility: 'public', highSide: 'left',
    guideMm: [p(0, 8100), p(12000, 8100)], seed: 0,
    stations: [{ distanceMm: 0, bottomElevationMm: 1200, topElevationMm: 8100, overhangMm: 400 }] }]
  const geo = compileGeology(scene([ground], [cavity('tunnel')]))
  const sample = slopeGroundSampler(geo, 'mountain')
  let bare = 0, covered = 0, tunnel = 0
  for (const x of [-1, 0, 2300, 3750.25, 6000, 11500, 12000]) for (const y of [0, 1700, 2777, 6100, 8050, 8100, 9100]) {
    const point = p(x, y)
    const span = geo.terrainIntervalsAt('mountain', point, 'excavated').at(-1)
    const result = sample(point)
    if (!span || span.top !== 'ground' || span.topCliffId !== undefined) {
      if (span?.topCliffId) covered++
      expect(result).toBeUndefined()
      continue
    }
    if (span.bottomEntityId === 'tunnel') tunnel++
    bare++
    expect(result?.topElevationMm).toBe(span.topElevationMm)
    expect(result?.bottomElevationMm).toBe(span.bottomElevationMm)
    expect(result?.entityId).toBe(span.entityId)
    expect(result?.topNormal).toEqual(span.topNormal)
    expect(sample(point, false)?.topElevationMm).toBe(span.topElevationMm)
  }
  expect(bare).toBeGreaterThan(tunnel)
  expect(covered).toBeGreaterThan(0)
  expect(tunnel).toBeGreaterThan(0)
})

it('matches clearance against exact facet bounds before and after meshing, including a shared cell edge', () => {
  const ground = view('mountain', 0)
  field(ground, (x, y) => (x === 5 && y === 3 ? 7000 : 21 * x * x - 78 * y))
  for (const cuts of [[], [cavity('tunnel')]]) {
    const geo = compileGeology(scene([ground], cuts))
    for (const meshed of [false, true]) {
      if (meshed) Array.from(geo.tiles('mountain'))
      for (const x of [-8000, -210, 0, 3999.999999, 4000, 4000.000001, 4800, 7700, 12000, 13000]) {
        for (const minimum of [-2600, 0, 2000, 7100]) {
          const box = { x, y: 2400, width: 125, height: 2300 }
          let exact = minimum
          for (const { a, b, c } of geo.facetsIn('mountain', box, minimum)) {
            exact = Math.max(exact, Math.ceil(Math.max(a.elevationMm, b.elevationMm, c.elevationMm)))
          }
          expect(clearanceCeiling(geo, 'mountain', box, minimum)).toBe(exact)
        }
      }
    }
  }
})

function room(id: string, floorId: string, elevationMm: number): RoomV2 {
  return { id, floorId, elevationMm, polygonMm: rect(3500, 2500, 8500, 7500), visibility: 'public',
    name: id, purpose: '', floorMaterial: 'wood-floor' }
}

function island() {
  const v = view('sky', 22000, 'patches')
  const land = (id: string, polygonMm: PointMm[]): TerrainAreaV2 => ({ id, floorId: v.floor.id, polygonMm,
    elevationMm: 22000, priority: 1, kind: 'ground', material: 'ground-rock', groundSupport: { mode: 'auto' }, visibility: 'public' })
  v.terrainAreas = [land('left', rect(1200, 1000, 6000, 9000)), land('right', rect(6000, 1000, 10800, 9000))]
  return v
}

function looseEdges(geology: GeologyV2, id: string, allowBorder: boolean, extent = bounds) {
  const edges = new Map<string, number>()
  const key = (q: WorldPointMm) => [q.x, q.y, q.elevationMm].map(n => Math.round(n * 100000)).join('/')
  for (const tile of geology.tiles(id)) for (const { a, b, c } of tile.facets) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (allowBorder && ((u.x === v.x && (u.x === extent.x || u.x === extent.x + extent.width)) ||
          (u.y === v.y && (u.y === extent.y || u.y === extent.y + extent.height)))) continue
      const k = [key(u), key(v)].sort().join(' -> ')
      edges.set(k, (edges.get(k) ?? 0) + 1)
    }
  }
  return [...edges.entries()].filter(([, n]) => n !== 2)
}

describe('one rock model for geometry, sections and spatial queries', () => {
  it('matches the full mesh on rays under an arch, through a concave notch and near the cut floor', () => {
    const cut = cavity('notch', { polygonMm: [p(2000,1000), p(10000,1000), p(10000,8000),
      p(5680,8000), p(5680,3000), p(5450,3000), p(5450,8000), p(2000,8000)] })
    const make = () => compileGeology(scene([view('mountain', 9000)], [cut]))
    const eager = make(), lazy = make()
    expect([...eager.tiles('mountain')]).not.toHaveLength(0)
    const rays = [
      [pos(2500,2200,1800), pos(9600,2200,3300)],
      [pos(2500,3300,1800), pos(9600,3300,1800)],
      [pos(9500,5800,1200), pos(2100,5800,3100)],
      [pos(9500,5800,3380), pos(2100,5800,4400)],
      [pos(3500,2100,1001), pos(6500,2100,999)],
      [pos(5600,2500,3400), pos(5600,2500,6000)],
    ]
    for (const [i, [a,b]] of rays.entries()) {
      const expected = eager.traceSegment(a, b), observed = lazy.traceSegment(a, b)
      if (!i) { expect(expected).toBeUndefined(); expect(observed).toBeUndefined(); continue }
      expect(expected).toBeDefined()
      expect(observed?.kind).toBe(expected?.kind)
      expect(observed?.distanceMm).toBeCloseTo(expected!.distanceMm, 5)
    }
  })

  it('matches individual cells on clear tiles, partial grid edges and overlapping ground finishes', () => {
    const land = view('plain', 0)
    land.boundsMm = land.floor.boundsMm = { x: -255, y: -70, width: 50290, height: 17130 }
    field(land, (x, y) => x * 1300 - y * 100)
    const base: TerrainAreaV2 = { id: 'base', floorId: land.floor.id, kind: 'ground', material: 'ground-rock',
      elevationMm: 0, priority: 1, visibility: 'public', polygonMm: rect(-5000, -5000, 60000, 25000) }
    land.terrainAreas = [base, { ...base, id: 'paint', priority: 2, polygonMm: rect(42100, 1200, 45100, 14600) }]
    const host = prepareHost(land, [], () => undefined)
    const tiles = [...compileGeology(scene([land])).tiles(land.floor.id)]
    for (const [i, extent] of [...tileExtents(host, land.boundsMm)].entries()) {
      const cells: GeologyFacetV2[] = []
      for (let j = extent.y; j < extent.endY; j++) {
        for (let k = extent.x; k < extent.endX; k++) appendCell(host, cells, k, j)
      }
      expect(tiles[i].facets).toEqual(cells)
      const heights = cells.flatMap(f => [f.a.elevationMm, f.b.elevationMm, f.c.elevationMm])
      expect(tiles[i].minElevationMm).toBe(Math.min(...heights))
      expect(tiles[i].maxElevationMm).toBe(Math.max(...heights))
    }
    expect(tiles[0].castsShadow).toBe(true)
    expect(tiles.at(-1)?.castsShadow).toBe(false)
  })

  it('grades shallow oblique banks across the geological grid and keeps the wet bed finish submerged', () => {
    const land = view('plain', 0)
    field(land, () => 240)
    const stream: TerrainAreaV2 = {
      id: 'stream', floorId: land.floor.id, kind: 'water', material: 'water-stream',
      elevationMm: -850, priority: 2, visibility: 'public',
      polygonMm: [p(1000, 1600), p(11000, 4600), p(11000, 7800), p(1000, 4800)],
      fluid: { mode: 'river', bank: 'soil', liquid: 'water', surfaceElevationMm: 0, depthMm: 850 },
    }
    land.terrainAreas = [stream]
    const smooth = compileGeology(scene([land]))
    const hard = compileGeology(scene([{ ...land, terrainAreas: [{ ...stream, fluid: { ...stream.fluid!, bank: 'masonry' } }] }]))
    const bankElevation = (geology: GeologyV2, x: number) => geology.groundAt(land.floor.id, p(x, 1300 + x * .3))!
    const stations = Array.from({ length: 21 }, (_, i) => 3000 + i * 250)
    const bankDeviation = (geology: GeologyV2) => stations.reduce((error, x) => error + Math.abs(bankElevation(geology, x)), 0)
    expect(bankDeviation(smooth)).toBeLessThan(bankDeviation(hard) / 2)
    expect(smooth.groundAt(land.floor.id, p(8500, 9500))).toBe(240)
    expect(smooth.groundAt(land.floor.id, p(7000, 5000))).toBe(-850)
    const facets = [...smooth.tiles(land.floor.id)].flatMap(tile => tile.facets)
    const bed = facets.filter(face => face.entityId === stream.id)
    expect(bed.length).toBeGreaterThan(0)
    expect(bed.every(({ a, b, c }) => Math.max(a.elevationMm, b.elevationMm, c.elevationMm) <= 0)).toBe(true)
  })

  it('welds the seeded weathered lip and spine to the same surface used by a tunnel', () => {
    const build = (seed: number) => {
      const sky = island()
      for (const area of sky.terrainAreas) area.groundSupport = { mode: 'auto', profile: 'weathered', depthMm: 6800, seed }
      return compileGeology(scene([sky], [cavity('shaft', { terrainFloorId: 'sky', floorId: 'sky',
        polygonMm: rect(4820, 400, 6940, 9900), bottomElevationMm: 19350, clearHeightMm: 1740, ceiling: { kind: 'flat' } })]))
    }
    const g = build(170)
    const floor = (geo: GeologyV2, x: number) => geo.terrainIntervalsAt('sky', p(x, 5000), 'host')[0].bottomElevationMm
    expect(floor(g, 1210)).toBeLessThan(20800)
    expect(floor(g, 6000)).toBeLessThan(floor(g, 1210) - 2200)
    expect(floor(g, 6000)).toBeGreaterThanOrEqual(15200)
    expect(floor(g, 6000)).toBe(floor(build(170), 6000))
    expect(floor(g, 6000)).not.toBe(floor(build(342), 6000))
    expect(g.traceSegment(pos(6000, 5000, 20100), pos(6000, 5000, 22100))?.pointMm.elevationMm).toBe(21090)
    expect(looseEdges(g, 'sky', false).slice(0, 6)).toEqual([])
  })

  it('keeps a cut between adjoining supports sealed through the sloping rock base', () => {
    const upper = island()
    upper.terrainAreas[0].groundSupport = { mode: 'floating', seed: 71, depthMm: 4400 }
    upper.terrainAreas[1].groundSupport = { mode: 'flat', depthMm: 1750 }
    const opening = cavity('arch', { floorId: 'gallery', terrainFloorId: 'sky', bottomElevationMm: 19640,
      polygonMm: [p(1732, 3200), p(10342, 4712), p(9120, 6848), p(1660, 5430)], clearHeightMm: 1210,
      ceiling: { kind: 'arch', axisDeg: 12, riseMm: 1170 } })
    const g = compileGeology(scene([upper, view('gallery', 19640, 'none')], [opening]))
    const heights = Array.from({ length: 60 }, (_, k) => pos(2012 + k * 132, 3400 + k * 43, 23400))
    const hits = () => heights.map(a => g.traceSegment(a, { ...a, elevationMm: 8000 })?.pointMm.elevationMm)
    const cold = hits()
    expect(looseEdges(g, 'sky', false).slice(0, 8)).toEqual([])
    for (const [i, h] of hits().entries()) {
      const top = g.terrainIntervalsAt('sky', heights[i], 'excavated').at(-1)?.topElevationMm
      if (h !== undefined) {
        expect(h).toBeCloseTo(top!, 5)
        expect(h).toBeCloseTo(cold[i]!, 5)
      } else expect(top).toBeUndefined()
    }
  })

  it('keeps arbitrary slanted galleries watertight at their entry and exit', () => {
    let seed = 0
    const next = (length: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor(seed * length / 2 ** 32)
    }
    const rectangle = () => {
      const angle = next(359) * Math.PI / 180
      const c = Math.cos(angle), s = Math.sin(angle)
      return rect(-4110, -1070, 4210, 1730).map(q => p(Math.round(6100 + q.x * c - q.y * s), Math.round(4880 + q.x * s + q.y * c)))
    }
    // Near-coincident stations of three angled arches produce slivers
    // smaller than a square micrometre, still required to close each shell.
    for (const initial of [7719, 1735141313, 596246673, 286413891, 3483902379, 411475125, 1851773163]) {
      seed = initial
      const host = view('mountain', 0)
      field(host, (x, y) => -6500 + x * 1660 + y * 240 + next(1400))
      const cuts = Array.from({ length: 3 }, (_, i) => cavity(String(i), {
        bottomElevationMm: next(6200) - 1500, clearHeightMm: 2000 + next(1200), polygonMm: rectangle(),
        ceiling: { kind: 'arch', axisDeg: next(359), riseMm: 430 + next(1130) } }))
      const g = compileGeology(scene([host], cuts))
      const bad = looseEdges(g, 'mountain', true)
      expect(bad.slice(0, 6), 'gallery seed ' + initial).toEqual([])
    }
  })

  it('cuts a sloped opening in place, preserving both the arch and mountain top above an interior room', () => {
    const v = view('mountain', 0), cut = cavity('cut')
    v.excavations = [cut]
    field(v, x => Math.max(0, Math.min(10000, (x - 4) * 5000)))
    v.rooms = [{ ...room('inn', 'mountain', 1000), spaceId: cut.id, polygonMm: rect(5600, 3100, 9100, 6600) }]
    const geology = compileGeology(scene([v], [cut]))
    const point = p(7500, 4300)
    expect(geology.terrainIntervalsAt('mountain', point, 'host')).toMatchObject([{ topElevationMm: 10000 }])
    expect(geology.terrainIntervalsAt('mountain', point, 'excavated')).toMatchObject([
      { topElevationMm: 1000, top: 'excavation-floor' },
      { bottomElevationMm: 4400, bottom: 'excavation-ceiling', topElevationMm: 10000 },
    ])
    expect(geology.groundAt('mountain', point, cut.id)).toBe(1000)
    expect(geology.terrainSurfaceAt('mountain', point)?.pointMm.elevationMm).toBe(10000)
    const hit = geology.traceSegment(pos(1500, 4300, 2300), pos(11000, 4300, 2300))
    expect(hit).toMatchObject({ kind: 'rock', spaceId: cut.id, normal: { x: -1 } })
    expect(hit?.pointMm.x).toBeCloseTo(9700)
    for (let y = 1750; y < 6900; y += 83) {
      const roof = geology.traceSegment(pos(8055, y, 1500), pos(8055, y, 8500))
      expect(roof?.kind).toBe('excavation-ceiling')
      expect(roof?.pointMm.elevationMm).toBeCloseTo(excavationTopMm(cut, p(8055, y)), 5)
    }
    const slice = geology.solidSlice('mountain', 2200)
    expect(slice).toHaveLength(1)
    const contour = slice[0][0].map(([x, y]) => ({ x, y }))
    expect(pointInPolygonMm(point, contour)).toBe(false)
    expect(pointInPolygonMm(p(10000, 4300), contour)).toBe(true)
    expect(geology.section('mountain', 2200)).toContainEqual([p(9700, 6900), p(9700, 1700)])
    expect(looseEdges(geology, 'mountain', true).slice(0, 6)).toEqual([])
  })

  it('merges overlapping voids, preserves a separating slab, and uses a level natural crown', () => {
    const v = view('mountain', 0), gallery = view('gallery', 5000, 'none')
    field(v, () => 13000)
    const cuts = [cavity('a', { ceiling: { kind: 'natural' } }),
      cavity('b', { bottomElevationMm: 2500, ceiling: { kind: 'flat' } }),
      cavity('c', { floorId: 'gallery', bottomElevationMm: 6200, ceiling: { kind: 'arch', axisDeg: 33, riseMm: 900 } })]
    const g = compileGeology(scene([v, gallery], cuts))
    const layers = g.terrainIntervalsAt('mountain', mid, 'excavated')
    expect(layers).toHaveLength(3)
    expect(layers[1]).toMatchObject({ bottomElevationMm: 4900, topElevationMm: 6200 })
    expect(layers[1]).toMatchObject({ bottomEntityId: 'b', entityId: 'c' })
    expect(layers[2].bottomEntityId).toBe('c')
    expect(g.terrainSurfaceAt('mountain', mid)?.entityId).toBeUndefined()
    expect(g.groundAt('gallery', mid, 'c')).toBe(6200)
    expect(g.terrainSurfaceAt('gallery', mid)).toBeUndefined()
    expect(g.traceSegment(pos(6000, 5000, 2000), pos(6000, 5000, 4700))).toBeUndefined()
    expect(g.traceSegment(pos(6000, 5000, 7000), pos(6000, 5000, 11500))?.pointMm.elevationMm)
      .toBeCloseTo(excavationTopMm(cuts[2], mid))
    expect(looseEdges(g, 'mountain', true).slice(0, 6)).toEqual([])
  })

  it('grows one finite base below adjacent paints and opens a mining shaft through the bottom', () => {
    const sky = island()
    const shaft = cavity('shaft', { terrainFloorId: 'sky', floorId: 'mine', polygonMm: rect(5300, 4400, 6850, 5550),
      bottomElevationMm: 10000, clearHeightMm: 11500, ceiling: { kind: 'flat' } })
    const g = compileGeology(scene([view('land', 0), sky, view('mine', 10000, 'none')], [shaft]))
    const span = g.terrainIntervalsAt('sky', mid, 'host')[0]
    expect(g.patchOutlines('sky')).toHaveLength(1)
    expect(span.bottom).toBe('floating-rock')
    expect(span.bottomElevationMm).toBeGreaterThan(0)
    expect(span.bottomElevationMm).toBeLessThan(20000)
    expect(g.terrainIntervalsAt('sky', p(500, 500), 'host')).toEqual([])
    expect(g.solidSlice('sky', 0)).toEqual([])
    const upper = g.solidSlice('sky', 0, 'surface')
    expect(upper).toHaveLength(1)
    expect(g.solidSlice('sky', 0, 'surface')).toBe(upper)
    expect(g.solidSlice('sky', 23000, 'surface')).toEqual([])
    expect(g.solidSlice('sky', 21000, 'surface')[0]).toHaveLength(1)
    expect(g.terrainIntervalsAt('sky', mid, 'excavated')).toMatchObject([{ bottomElevationMm: 21500, topElevationMm: 22000 }])
    expect(g.traceSegment(pos(6000, 5000, 12000), pos(6000, 5000, 22100))?.pointMm.elevationMm).toBeCloseTo(21500)
    expect(g.traceSegment(pos(3000, 5000, 12000), pos(3000, 5000, 22100))?.kind).toBe('floating-rock')
    expect(looseEdges(g, 'sky', false).slice(0, 6)).toEqual([])
  })

  it('suppresses the cone above a supported roof but not above the adjacent open air', () => {
    const deck = view('deck', 19000, 'none')
    deck.rooms = [room('base', 'deck', 19000)]
    const sky = island()
    const g = compileGeology(scene([deck, sky]))
    expect(g.terrainIntervalsAt('sky', mid, 'host')[0]).toMatchObject({ bottom: 'rock', bottomElevationMm: 21980 })
    expect(g.terrainIntervalsAt('sky', p(2000, 5000), 'host')[0].bottom).toBe('floating-rock')
    expect(createTerrainProvider(sky).isInsidePlayable(.1, .1)).toBe(false)
    const flat = island()
    for (const area of flat.terrainAreas) area.groundSupport = { mode: 'flat', depthMm: 940 }
    expect(compileGeology(scene([flat])).terrainIntervalsAt('sky', mid, 'host')[0].bottomElevationMm).toBe(21060)
  })

  it('prevents a narrow roof deck between sample stations from sprouting rock underneath', () => {
    const deck = view('loft', 19000, 'none')
    const polygonMm = rect(3120, 3120, 7810, 6820)
    deck.rooms = [{ ...room('roof', 'loft', 19000), polygonMm }]
    const sky = island()
    sky.terrainAreas = [{ ...sky.terrainAreas[0], polygonMm }]
    const g = compileGeology(scene([deck, sky]))
    for (const p of polygonMm) {
      const span = g.terrainIntervalsAt('sky', p, 'host')[0]
      expect(span.bottom).toBe('rock')
      expect(span.bottomElevationMm).toBeCloseTo(21980)
    }
    const facets = [...g.tiles('sky')].flatMap(tile => tile.facets)
    expect(facets.some(f => f.kind === 'floating-rock')).toBe(false)
    expect(looseEdges(g, 'sky', false)).toEqual([])
  })

  it('keeps support priority independent of the first disconnected patch with the same style', () => {
    const sky = island()
    const [a, b] = sky.terrainAreas
    sky.terrainAreas = [
      { ...a, priority: 7, polygonMm: rect(1000, 500, 3500, 5600) },
      { ...b, id: 'deck', priority: 6, groundSupport: { mode: 'flat', depthMm: 700 }, polygonMm: rect(6400, 4000, 9200, 6000) },
      { ...b, priority: 2, polygonMm: rect(4700, 1000, 10800, 9000) },
    ]
    const g = compileGeology(scene([sky]))
    const point = p(7500, 5000)
    expect(g.terrainIntervalsAt('sky', point, 'host')[0]).toMatchObject({ entityId: 'deck', bottomElevationMm: 21300 })
    const hits = () => g.traceSegment(pos(5400, 2700, 0), pos(5400, 2700, 25000))
    expect(hits()?.entityId).toBe('right')
    expect(looseEdges(g, 'sky', false).slice(0, 6)).toEqual([])
    expect(hits()?.entityId).toBe('right')
  })

  it('closes the underside when a patch crosses the edge of the editable rectangle', () => {
    const sky = island()
    sky.terrainAreas = [{ ...sky.terrainAreas[0], polygonMm: rect(-1600, 931, 10731, 13852) }]
    const g = compileGeology(scene([sky]))
    for (const [outline] of g.patchOutlines('sky')) for (const v of outline) {
      expect(v.x).toBeGreaterThanOrEqual(0)
      expect(v.y).toBeLessThanOrEqual(bounds.height)
    }
    expect(looseEdges(g, 'sky', false).slice(0, 6)).toEqual([])
  })

  it('honours an offset 250 mm high peak inside a much wider borrowed floor', () => {
    const host = view('land', 0), above = view('deck', 26000, 'none')
    host.boundsMm = host.floor.boundsMm = above.boundsMm = above.floor.boundsMm = { ...bounds, x: -5000, width: 250000 }
    host.floor.heightfield = { cols: 3, rows: 3, cellSizeMm: 250, originMm: p(5987, 4413),
      rleMm: encodeHeightfieldRle([26000,26000,26000,26000,30200,26000,26000,26000,26000]) }
    above.floor.surfaceHostFloorId = 'land'
    above.rooms = [room('home', 'deck', 26000)]
    const s = resolveSupportedFloors(scene([host, above]))
    const geo = compileGeology(s)
    expect(s.floors[1].rooms[0].elevationMm).toBe(30200)
    expect(geo.groundAt('deck', p(6237, 4663))).toBe(30200)
    const ray = () => geo.traceSegment(pos(6237, 4663, 37000), pos(6237, 4663, 21000))
    expect(ray()?.pointMm.elevationMm).toBeCloseTo(30200)
    expect([...geo.tiles('land')].length).toBeGreaterThan(1)
    expect(ray()?.pointMm.elevationMm).toBeCloseTo(30200)
  })

  it('retains a ridge crossing a room edge even when no vertex inside the room reaches that height', () => {
    const land = view('land', 0), upper = view('deck', 26000, 'none')
    field(land, (x, y) => x === 6 && y === 5 ? 30001 : 26000)
    upper.floor.surfaceHostFloorId = 'land'
    upper.rooms = [{ ...room('hall', 'deck', 26000), polygonMm: rect(1100, 3500, 5750, 7900) }]
    // The summit is outside, 250 mm beyond the right-hand wall. Its
    // descending triangle crosses the wall at 29000.75 mm.
    const input = scene([land, upper], [cavity('mine', { terrainFloorId: 'land', floorId: 'land' })])
    const projected = resolveSupportedFloors(input)
    expect(projected.floors[1].rooms[0].elevationMm).toBe(29001)
    expect(upper.rooms[0].elevationMm).toBe(26000)
  })

  it.each(['gm', 'player'] as const)('preserves the filtered upper faces and buried arches before and after welding (%s)', audience => {
    const host = view('mountain', 0)
    host.audience = audience
    field(host, (x, y) => x === 6 && y === 5 ? 13001 : 13000)
    const high = cavity('high', { visibility: 'gm', bottomElevationMm: 6000, ceiling: { kind: 'arch', axisDeg: 43, riseMm: 1300 } })
    const low = cavity('low', { ceiling: { kind: 'arch', axisDeg: 27, riseMm: 940 } })
    const geology = compileGeology(scene([host], [high, low]))
    const query = () => {
      const upper = geology.facetsIn('mountain', bounds, 13000)
      expect(upper.length).toBeGreaterThan(0)
      const all = geology.facetsIn('mountain', bounds)
      expect(upper).toEqual(all.filter(f => Math.max(f.a.elevationMm, f.b.elevationMm, f.c.elevationMm) > 13000))
      expect(all.some(f => f.spaceId === 'high')).toBe(audience === 'gm')
      const x = 5863, y = 4507
      const ceiling = (h: number) => geology.traceSegment(pos(x, y, h), pos(x, y, 12500))
      expect(ceiling(1500)?.pointMm.elevationMm).toBeCloseTo(excavationTopMm(low, p(x, y)), 5)
      if (audience === 'gm') expect(ceiling(6400)?.pointMm.elevationMm).toBeCloseTo(excavationTopMm(high, p(x, y)), 5)
      else expect(ceiling(6400)).toBeUndefined()
    }
    query()
    expect(looseEdges(geology, 'mountain', true)).toEqual([])
    query()
  })

  it('projects a joined foundation onto its filtered host, including an interior peak, without modifying the source', () => {
    const top = view('top', 26000, 'none'), host = view('host', 0)
    field(host, (x, y) => x === 6 && y === 5 ? 30000 : 26000)
    top.floor.surfaceHostFloorId = host.floor.id
    top.rooms = [room('A', 'top', 26000), { ...room('B', 'top', 26000), polygonMm: rect(8500, 2500, 11000, 7500) }]
    top.walls = [{ id: 'join', startMm: p(8500, 2500), endMm: p(8500, 7500), roomIds: ['A', 'B'],
      heightMm: 3000, elevationMm: 26000, thicknessMm: 160, style: 'ruins-stone', floorId: 'top', blocksMovement: true,
      blocksSight: true, openings: [] }]
    const source = scene([host, top])
    const projected = resolveSupportedFloors(source)
    expect(compileGeology(projected)).toBe(compileGeology(source))
    const high = projected.floors[1]
    expect(high.rooms.map(r => r.elevationMm)).toEqual([30000, 30000])
    expect(high.walls[0].elevationMm).toBe(30000)
    expect(top.rooms[0].elevationMm).toBe(26000)
    expect(geologyForView(high).groundAt('top', mid)).toBe(30000)
    expect(createTerrainProvider(high).getGroundHeightAt(6, 5)).toBe(30)
    expect(resolveSupportedFloors(projected)).toBe(projected)
  })

  it('routes outward flow to a zero-level ocean and suppresses inward falls and interior paint seams', () => {
    const sky = island()
    sky.environment = { ...sky.environment, globalWaterLevelMm: 0 }
    const river: TerrainAreaV2 = { id: 'river', floorId: 'sky', kind: 'water', material: 'water-stream',
      elevationMm: 21700, priority: 2, visibility: 'public', polygonMm: rect(3200, 4000, 11500, 6000),
      fluid: { mode: 'river', bank: 'open', liquid: 'water', centerlineMm: [p(3300, 5000), p(11400, 5000)], surfaceElevationMm: 22000 } }
    sky.terrainAreas.push(river)
    const query = { audience: 'gm', traceSegment: () => undefined, supportBelow: () => undefined, mediumAt: () => 'water' } as unknown as SpatialQueryV2
    const spills = deriveSpills(scene([sky]), query)
    expect(spills).toEqual([{
      sourceFloorId: 'sky', sourceAreaId: 'river', landingKind: 'ocean', sourceElevationMm: 22000,
      landingElevationMm: 0, edgeMm: [p(10800, 4000), p(10800, 6000)],
      landingOffsetMm: { x: expect.any(Number), y: 0 },
    }])
    expect(spills[0].landingOffsetMm!.x).toBeGreaterThan(0)
    const reversed = { ...river, fluid: { ...river.fluid!, reversed: true } }
    expect(deriveSpills(scene([{ ...sky, terrainAreas: [...sky.terrainAreas.slice(0, 2), reversed] }]), query)).toEqual([])
  })

  it('keeps oblique crossing portals closed at their common arch, ramps and overlapped walls', () => {
    const host = view('mountain', 0)
    field(host, (x, y) => -5600 + x * 1480 + y * 354 + ((x * y) % 3) * 450)
    const cuts = [
      cavity('w', { bottomElevationMm: -700, clearHeightMm: 4600, ceiling: { kind: 'arch', axisDeg: 39, riseMm: 2320 },
        polygonMm: [p(1694, 2108), p(11370, 5775), p(9236, 9210), p(1325, 5346)] }),
      cavity('e', { bottomElevationMm: 2800, clearHeightMm: 3540, ceiling: { kind: 'arch', axisDeg: 97, riseMm: 610 },
        polygonMm: [p(7209, 514), p(9284, 1717), p(6117, 8481), p(3425, 8977)] }),
    ]
    const g = compileGeology(scene([host], cuts))
    expect(looseEdges(g, 'mountain', true).slice(0, 8)).toEqual([])
    expect(g.solidSlice('mountain', 4765)).not.toEqual([])
    for (let x = 91; x < bounds.width; x += 330) {
      const y = 2200 + (x * 723) % 6500
      const top = g.terrainIntervalsAt('mountain', p(x, y), 'excavated').at(-1)?.topElevationMm
      const surface = g.traceSegment(pos(x, y, 32000), pos(x, y, -32000))
      expect(surface?.pointMm.elevationMm).toBeCloseTo(top!, 5)
    }
  })

  it('reuses isolated tiles, updates slope shadows, and never reuses GM tiles for a player', () => {
    const host = view('mountain', 0)
    host.boundsMm = host.floor.boundsMm = { ...bounds, width: 48000 }
    const cut = cavity('hidden', { visibility: 'gm' })
    field(host, () => 10000)
    const compile = (v: WorldViewV2) => [...compileGeology(scene([v], [cut])).tiles(v.floor.id)]
    const before = compile(host)
    expect(before).toHaveLength(3)
    expect(before.map(tile => tile.castsShadow)).toEqual([true, false, false])
    const restyled = compileGeology(scene([host], [{ ...cut, entranceFrame: 'timber', cutColor: '#957555' }]))
    expect([...restyled.tiles(host.floor.id)].every((tile, i) => tile === before[i])).toBe(true)
    const next = { ...host, floor: { ...host.floor } }
    field(next, (x, y) => x === 8 && y === 7 ? 16000 : 10000)
    const after = compile(next)
    expect(before[0]).not.toBe(after[0])
    expect(before[1]).toBe(after[1])
    expect(before[2]).toBe(after[2])
    const player = { ...host, audience: 'player' as const }
    const playerTiles = compile(player)
    expect(playerTiles[0].castsShadow).toBe(false)
    expect(playerTiles[0].facets.some(face => face.spaceId === 'hidden')).toBe(false)
    expect(playerTiles[2]).not.toBe(after[2])
    expect(geologyForView(player).terrainIntervalsAt('mountain', mid, 'excavated')).toHaveLength(1)
  })

  it('builds the full-size relief in independent tiles and refines a crossing portal at most once per revision', () => {
    const host = view('mountain', 0)
    host.boundsMm = host.floor.boundsMm = { x: 0, y: 0, width: 112000, height: 92000 }
    host.terrainAreas = [{ id: 'plain', floorId: 'mountain', kind: 'ground', elevationMm: 0, priority: 0,
      polygonMm: rect(0, 0, 112000, 92000), material: 'ground-grass', visibility: 'public' }]
    const cols = 225, rows = 185
    host.floor.heightfield = { originMm: p(0, 0), cols, rows, cellSizeMm: 500,
      rleMm: encodeHeightfieldRle(Array.from({ length: cols * rows }, (_, i) =>
        Math.round(Math.min(26000, Math.max(0, (Math.floor(i / cols) - 87) * 2600)) + 320 * Math.sin(i % cols / 16)))) }
    const cut = cavity('cross', { polygonMm: rect(36200, 34100, 77500, 53900),
      ceiling: { kind: 'arch', axisDeg: 90, riseMm: 5300 } })
    const g = compileGeology(scene([host], [cut]))
    const first = [...g.tiles('mountain')]
    const next = compileGeology(scene([{ ...host }], [cut]))
    const again = [...next.tiles('mountain')]
    const slice = next.solidSlice('mountain', 2600)
    expect(slice.length).toBeGreaterThan(0)
    expect(first).toHaveLength(42)
    expect(first.every((tile, i) => tile === again[i])).toBe(true)
    expect(first.some(tile => tile.castsShadow)).toBe(true)
    expect(first.some(tile => !tile.castsShadow)).toBe(true)
    const hit = next.traceSegment(pos(56800, 14000, 3100), pos(56800, 62000, 3100))
    expect(hit?.pointMm.y).toBeCloseTo(53900)
    expect(first.reduce((sum, tile) => sum + tile.facets.length, 0)).toBeLessThan(120000)
  })

  it('keeps unchanged geometry across real audience projections and removes a sculpt-only island on undo', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 48000, heightMm: 16000 }))
    const floorId = store.addFloor({ name: 'floating', elevationMm: 21000 })!
    const at = p(4400, 4400)
    const project = () => compileGeology(filterSceneForAudience(store.getSnapshot(), 'player'))
    const initial = project()
    expect(initial.terrainSurfaceAt(floorId, at)).toBeUndefined()
    const before = [...initial.tiles('ground')]
    expect(before).toHaveLength(3)
    const sculpted = view(floorId, 21000)
    field(sculpted, (x, y) => x >= 3 && x <= 6 && y >= 3 && y <= 6 ? 2400 : 0)
    expect(store.setFloorHeightfield(floorId, sculpted.floor.heightfield)).toBe(true)
    const raised = project()
    expect(raised.terrainSurfaceAt(floorId, at)?.pointMm.elevationMm).toBe(23400)
    expect(raised.terrainSurfaceAt(floorId, p(8100, 5300))).toBeUndefined()
    expect([...raised.tiles('ground')].every((tile, i) => tile === before[i])).toBe(true)
    expect(store.undo()).toBe(true)
    expect(project().terrainSurfaceAt(floorId, at)).toBeUndefined()
    expect(store.redo()).toBe(true)
    expect(project().terrainSurfaceAt(floorId, at)?.pointMm.elevationMm).toBe(23400)
  })

  it('welds a skew arch across four independently scheduled tiles, including a cancelled partial build', () => {
    const v = view('mountain', 8000)
    v.boundsMm = v.floor.boundsMm = { x: -1200, y: -700, width: 24000, height: 22220 }
    const cut = cavity('through', { polygonMm: [p(4470, 13293), p(20040, 10900), p(18200, 17910), p(4712, 18803)],
      ceiling: { kind: 'arch', axisDeg: 111, riseMm: 1850 } })
    const g = compileGeology(scene([v], [cut]))
    const partial = g.tileSteps('mountain')[Symbol.iterator]()
    expect(partial.next().value).toBeUndefined()
    partial.return?.()
    const ray = () => g.traceSegment(pos(14800, 15300, 2320), pos(14800, 15300, 7500))
    const h = ray()?.pointMm.elevationMm
    expect(h).toBeCloseTo(excavationTopMm(cut, p(14800, 15300)), 5)
    const last = [...g.tiles('mountain', { x: 17800, y: 18200, width: 100, height: 100 })][0]
    expect(looseEdges(g, 'mountain', true, v.boundsMm).slice(0, 6)).toEqual([])
    expect(ray()?.pointMm.elevationMm).toBeCloseTo(h!, 5)
    expect([...g.tiles('mountain')].at(-1)).toBe(last)
  })
})
