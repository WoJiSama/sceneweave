import { describe, expect, it, vi } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, terrainHeightfieldSchema, WorldStore, type BoundsMm, type OpeningV2, type PathV2, type PointMm,
  type PropV2, type RoomV2, type TerrainAreaV2, type TerrainHeightfieldV2, type WallV2,
} from '@sceneweave/core'
import {
  applyTerrainBrush, compileColliders, createEmptyHeightfield, createTerrainProvider, decodeHeightfieldRle,
  editorSupportScene, encodeHeightfieldRle, hasNonZeroHeightfield, heightfieldFromGrayscale, prepareSpatialScene, sampleHeightfieldMm, sampleHeightfieldNormal,
  type WorldKitColliderV2,
} from './index.js'

const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x0: number, y0: number, x1: number, y1: number) => [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)]
const bounds = { x: 0, y: 0, width: 12000, height: 10000 }

function world(box: BoundsMm = bounds, datum = 0) {
  const doc = createBlankWorld({ widthMm: box.width, heightMm: box.height })
  doc.floors[0].boundsMm = box
  doc.floors[0].elevationMm = datum
  doc.terrainAreas[0].elevationMm = datum
  doc.terrainAreas[0].polygonMm = rect(box.x, box.y, box.x + box.width, box.y + box.height)
  return doc
}

function room(id: string, polygonMm: PointMm[], elevationMm: number, floorMaterial: RoomV2['floorMaterial'] = 'wood-floor'): RoomV2 {
  return { id, floorId: 'ground', name: id, purpose: '', polygonMm, elevationMm, floorMaterial, visibility: 'public' }
}

function area(id: string, kind: TerrainAreaV2['kind'], polygonMm: PointMm[], elevationMm: number, priority = 1): TerrainAreaV2 {
  return { id, kind, floorId: 'ground', polygonMm, elevationMm, priority, material: kind === 'water' ? 'water-stream' : 'ground-rock', visibility: 'public' }
}

function path(id: string, kind: PathV2['kind'], centerlineMm: PointMm[], patch: Partial<PathV2> = {}): PathV2 {
  return { id, kind, floorId: 'ground', centerlineMm, elevationMm: 0, widthMm: 1000, material: 'path-cobble', visibility: 'public', ...patch }
}

function grid(cols: number, rows: number, samples: number[], originMm = p(0, 0)): TerrainHeightfieldV2 {
  return { originMm, cellSizeMm: 1000, cols, rows, rleMm: encodeHeightfieldRle(samples) }
}

function containsXZ(box: WorldKitColliderV2, x: number, z: number) {
  return x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ
}

describe('millimetre heightfields', () => {
  it('shares only validated editor grids and keeps the decoder result private to each caller', () => {
    const doc = world()
    doc.floors[0].heightfield = grid(3, 2, [-7, 2, 53, 53, 1, 2])
    const view = prepareSpatialScene(editorSupportScene(new WorldStore(doc).getSnapshot())).floors[0]
    const hf = view.floor.heightfield!
    const parse = vi.spyOn(terrainHeightfieldSchema, 'parse')
    try {
      const first = decodeHeightfieldRle(hf)
      first[0] = 9
      const calls = parse.mock.calls.length
      expect(decodeHeightfieldRle(hf)[0]).toBe(-7)
      expect(parse).toHaveBeenCalledTimes(calls)
      const mutable = Object.freeze({ ...hf, rleMm: [...hf.rleMm] })
      expect(decodeHeightfieldRle(mutable)[0]).toBe(-7)
      mutable.rleMm[1] = 400
      expect(decodeHeightfieldRle(mutable)[0]).toBe(400)
      mutable.rleMm[0] = 0
      expect(() => decodeHeightfieldRle(mutable)).toThrow()
    } finally { parse.mockRestore() }
  })

  it('quantizes and merges signed row-major runs, validates dimensions before decoding and returns independent samples', () => {
    const samples = Float64Array.of(-2.4, -2, -1.6, 0, -0.25, 1.6, 2, 1.51)
    const rleMm = encodeHeightfieldRle(samples)
    expect(rleMm).toEqual([3, -2, 2, 0, 3, 2])
    const hf = { ...grid(4, 2, []), rleMm }
    const decoded = decodeHeightfieldRle(hf)
    expect(decoded).toEqual(Int32Array.of(-2, -2, -2, 0, 0, 2, 2, 2))
    expect(encodeHeightfieldRle(decoded)).toEqual(rleMm)
    decoded[0] = 100
    expect(decodeHeightfieldRle(hf)[0]).toBe(-2)
    expect(encodeHeightfieldRle([])).toEqual([])
    for (const sample of [Infinity, NaN, -50001, 50001]) expect(() => encodeHeightfieldRle([sample])).toThrow()
    for (const bad of [[8], [7, 0], [9, 0], [0, 2, 8, 0], [8, 1.5], [8, 50001]]) expect(() => decodeHeightfieldRle({ ...hf, rleMm: bad })).toThrow()
    expect(() => decodeHeightfieldRle({ ...hf, cols: 1000000 })).toThrow()
  })

  it('covers partial cells, caps the grid at 257 vertices per axis and fits a sculpted 36 m hill under 3 kB', () => {
    expect(createEmptyHeightfield({ x: -2500, y: 350, width: 2499, height: 0 })).toEqual({
      originMm: p(-2500, 350), cellSizeMm: 1000, cols: 4, rows: 2, rleMm: [8, 0],
    })
    expect(createEmptyHeightfield({ x: 0, y: 0, width: 2000000, height: 2000000 }, 250)).toMatchObject({ cols: 257, rows: 257, rleMm: [66049, 0] })
    expect(() => createEmptyHeightfield(bounds, 249)).toThrow()
    const plain = createEmptyHeightfield({ x: 0, y: 0, width: 36000, height: 36000 })
    const hill = applyTerrainBrush(plain, { mode: 'raise', centerMm: p(18000, 18000), radiusMm: 11000, strengthMm: 4000 })
    expect(hasNonZeroHeightfield(undefined)).toBe(false)
    expect(hasNonZeroHeightfield(plain)).toBe(false)
    expect(hasNonZeroHeightfield(hill)).toBe(true)
    expect(sampleHeightfieldMm(hill, 18000, 18000)).toBe(4000)
    expect(hill.rleMm).toEqual(encodeHeightfieldRle(decodeHeightfieldRle(hill)))
    // All keys and samples in a serialized heightfield are ASCII, one byte per character.
    expect(JSON.stringify(hill).length).toBeLessThan(3000)
  })

  it('samples all four bilinear weights and analytical Y-up slopes with clamped edges and an offset origin', () => {
    const hf = grid(2, 2, [0, 1000, 2000, 5000], p(-4000, 9000)), decoded = decodeHeightfieldRle(hf)
    expect(sampleHeightfieldMm(hf, -3750, 9500, decoded)).toBe(1500)
    expect(sampleHeightfieldMm(hf, -5000, 9500)).toBe(1000)
    expect(sampleHeightfieldMm(hf, 0, 12000)).toBe(5000)
    const n = sampleHeightfieldNormal(hf, -3750, 9500, decoded)
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1)
    expect(n.x / n.y).toBeCloseTo(-2)
    expect(n.z / n.y).toBeCloseTo(-2.5)
    expect(sampleHeightfieldNormal(hf, -5000, 9500).x).toBe(0)
    expect(sampleHeightfieldNormal(hf, 0, 12000)).toEqual({ x: 0, y: 1, z: 0 })
    expect(() => sampleHeightfieldMm(hf, 0, 0, new Int32Array(2))).toThrow()
  })

  it('raises and lowers with smoothstep falloff, leaves the radius boundary alone, and clamps only affected vertices', () => {
    const plain = createEmptyHeightfield(bounds), brush = { centerMm: p(3000, 3000), radiusMm: 4000, strengthMm: 640 }
    const hill = applyTerrainBrush(plain, { ...brush, mode: 'raise' })
    expect(sampleHeightfieldMm(hill, 3000, 3000)).toBe(640)
    expect(sampleHeightfieldMm(hill, 4000, 3000)).toBe(540)
    expect(sampleHeightfieldMm(hill, 5000, 3000)).toBe(320)
    expect(sampleHeightfieldMm(hill, 7000, 3000)).toBe(0)
    expect(applyTerrainBrush(hill, { ...brush, mode: 'lower' })).toEqual(plain)
    const high = applyTerrainBrush(plain, { ...brush, strengthMm: 100000, mode: 'raise' })
    const low = applyTerrainBrush(high, { ...brush, strengthMm: 100000, mode: 'lower' })
    expect(sampleHeightfieldMm(high, 3000, 3000)).toBe(24000)
    expect(sampleHeightfieldMm(low, 3000, 3000)).toBe(-12000)
    expect(sampleHeightfieldMm(applyTerrainBrush(plain, { ...brush, mode: 'lower', minElevationMm: -100 }), 3000, 3000)).toBe(-100)
    expect(applyTerrainBrush(hill, { ...brush, mode: 'raise', centerMm: p(-10000, -10000) })).toBe(hill)
    expect(applyTerrainBrush(hill, { ...brush, mode: 'lower', strengthMm: 0 })).toBe(hill)
    expect(() => applyTerrainBrush(hill, { ...brush, mode: 'raise', maxElevationMm: -20000 })).toThrow()
  })

  it('smooths from the original 3×3 neighbourhood and flattens towards an explicit or sampled centre target', () => {
    const spike = grid(3, 3, [0, 0, 0, 0, 9000, 0, 0, 0, 0])
    const brush = { centerMm: p(1000, 1000), radiusMm: 2000, strengthMm: 10000 }
    const smooth = decodeHeightfieldRle(applyTerrainBrush(spike, { ...brush, mode: 'smooth' }))
    expect(smooth[4]).toBe(1000)
    expect([smooth[1], smooth[3], smooth[5], smooth[7]]).toEqual([750, 750, 750, 750])
    const implicit = applyTerrainBrush(spike, { ...brush, mode: 'flatten' })
    expect(sampleHeightfieldMm(implicit, 1000, 1000)).toBe(9000)
    expect(sampleHeightfieldMm(implicit, 2000, 1000)).toBe(4500)
    const flat = applyTerrainBrush(spike, { ...brush, mode: 'flatten', targetElevationMm: 1000 })
    expect(sampleHeightfieldMm(flat, 1000, 1000)).toBe(1000)
    expect(sampleHeightfieldMm(flat, 2000, 1000)).toBe(500)
    expect(sampleHeightfieldMm(applyTerrainBrush(spike, { ...brush, mode: 'flatten', targetElevationMm: 0, strengthMm: 100 }), 1000, 1000)).toBe(8900)
    expect(sampleHeightfieldMm(spike, 1000, 1000)).toBe(9000)
  })

  it('bilinearly imports decoded grayscale PNG pixels in physical coordinates, including one-pixel and partial-cell spans', () => {
    const input = { width: 2, height: 2, grayscale: Uint8Array.of(0, 255, 64, 128), originMm: p(-500, 300),
      spanWidthMm: 2000, spanDepthMm: 2000, cellSizeMm: 1000, minElevationMm: -1000, maxElevationMm: 1550 }
    const hf = heightfieldFromGrayscale(input)
    expect(hf.originMm).toEqual(input.originMm)
    expect(decodeHeightfieldRle(hf)).toEqual(Int32Array.of(-1000, 275, 1550, -680, 118, 915, -360, -40, 280))
    expect(decodeHeightfieldRle(heightfieldFromGrayscale({ ...input, spanWidthMm: 1500 })).slice(0, 3)).toEqual(Int32Array.of(-1000, 700, 1550))
    expect(heightfieldFromGrayscale({ ...input, width: 1, height: 1, grayscale: Uint8Array.of(128) }).rleMm).toEqual([9, 280])
    expect(() => heightfieldFromGrayscale({ ...input, width: 3 })).toThrow()
    expect(() => heightfieldFromGrayscale({ ...input, spanDepthMm: 0 })).toThrow()
    expect(() => heightfieldFromGrayscale({ ...input, minElevationMm: 2000 })).toThrow()
  })
})

describe('hybrid WorldKit terrain provider', () => {
  it('preserves overlap order, edge blending and off-map queries after indexing sparse rooms and paint', () => {
    const doc = world({ x: -3400, y: 2300, width: 20000, height: 15000 })
    doc.rooms.push(room('a', rect(-3500, 3300, -1900, 4700), 700), room('b', rect(-2000, 4300, -1200, 6300), 1600),
      room('c', rect(-1100, 3500, -400, 4100), -600))
    doc.terrainAreas.push(area('ledge', 'ground', rect(-3900, 2200, 1400, 4600), 210),
      area('top', 'ground', rect(-3500, 3200, 100, 4800), 870), area('pool', 'water', rect(-1400, 3600, -300, 4800), -490))
    const view = filterWorldForAudience(doc, 'gm')
    const direct = createTerrainProvider(view, { foundationBlendM: 0.85 })
    const far = Array.from({ length: 15 }, (_, i) => {
      const x = 3500 + i % 5 * 2650, y = 2500 + Math.floor(i / 5) * 4600
      return rect(x, y, x + 900, y + 1100)
    })
    const indexed = createTerrainProvider({ ...view,
      rooms: [...view.rooms, ...far.map((ring, i) => room('extra-' + i, ring, 2000))],
      terrainAreas: [...view.terrainAreas, ...far.map((ring, i) => area('hill-' + i, 'ground', ring, -500))],
    }, { foundationBlendM: 0.85 })
    for (const x of [-5, -3.6, -3.5, -2.4, -2, -1.93, -1.85, -1.2, -1.15, -0.4, 0, 1.8]) {
      for (const z of [1.8, 2.2, 2.45, 3.3, 3.7, 4.32, 4.6, 4.7, 5.1, 6.55]) {
        expect(indexed.getHeightAt(x, z)).toBe(direct.getHeightAt(x, z))
        expect(indexed.getNormalAt(x, z)).toEqual(direct.getNormalAt(x, z))
        expect(indexed.getSurfaceType(x, z)).toBe(direct.getSurfaceType(x, z))
        expect(indexed.isInsidePlayable(x, z)).toBe(direct.isInsidePlayable(x, z))
      }
    }
  })

  it('retains the floor datum under a material-only ground polygon and translates every centred query by the floor centre', () => {
    const doc = world({ x: -4000, y: 6000, width: 8000, height: 6000 }, 2000)
    doc.floors[0].heightfield = grid(2, 2, [0, 1000, 2000, 3000], p(-2000, 8000))
    const view = filterWorldForAudience(doc, 'player')
    const absolute = createTerrainProvider(view), centered = createTerrainProvider(view, { centered: true })
    expect(absolute.getBounds()).toEqual({ minX: -4, maxX: 4, minZ: 6, maxZ: 12 })
    expect(centered.getBounds()).toEqual({ minX: -4, maxX: 4, minZ: -3, maxZ: 3 })
    expect(absolute.getHeightAt(-1.75, 8.5)).toBe(3.25)
    expect(centered.getGroundHeightAt(-1.75, -0.5)).toBe(3.25)
    const normal = centered.getNormalAt(-1.75, -0.5)
    expect(normal.x / normal.y).toBeCloseTo(-1)
    expect(normal.z / normal.y).toBeCloseTo(-2)
    expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1)
    centered.getBounds().maxZ = 0
    expect(centered.isInsidePlayable(4, 3)).toBe(true)
    for (const [x, z] of [[4.01, 0], [0, -3.1], [NaN, 0], [0, Infinity]]) expect(centered.isInsidePlayable(x, z)).toBe(false)
  })

  it('pins the room interior and polygon edge, uses a radial 0.5 m foundation band, and excludes a private foundation from the player view', () => {
    const doc = world(), hf = createEmptyHeightfield(bounds)
    doc.floors[0].heightfield = { ...hf, rleMm: [hf.rows * hf.cols, 4000] }
    doc.rooms.push(room('cabin', rect(4000, 4000, 7000, 7000), 1000),
      { ...room('hidden', rect(8500, 4000, 10000, 6000), -2000), visibility: 'gm' })
    const view = filterWorldForAudience(doc, 'player'), terrain = createTerrainProvider(view)
    expect(terrain.getHeightAt(5, 5)).toBe(1)
    expect(terrain.getGroundHeightAt(4, 5)).toBe(1)
    expect(terrain.getNormalAt(5, 5)).toEqual({ x: 0, y: 1, z: 0 })
    expect(terrain.getHeightAt(3.875, 5)).toBeCloseTo(1.46875)
    expect(terrain.getHeightAt(3.75, 5)).toBeCloseTo(2.5)
    expect(terrain.getHeightAt(3.5, 5)).toBe(4)
    expect(terrain.getHeightAt(3, 5)).toBe(4)
    expect(terrain.getHeightAt(3.75, 3.75)).toBeGreaterThan(2.5)
    expect(terrain.getSurfaceType(5, 5)).toBe('wood')
    expect(createTerrainProvider(view, { foundationBlendM: 0 }).getHeightAt(3.99, 5)).toBe(4)
    expect(createTerrainProvider(view, { foundationBlendM: 1 }).getHeightAt(3.5, 5)).toBe(2.5)
    expect(terrain.getHeightAt(9, 5)).toBe(4)
    expect(createTerrainProvider(filterWorldForAudience(doc, 'gm')).getHeightAt(9, 5)).toBe(-2)
  })

  it('joins overlapping foundation bands continuously and keeps each neighbouring room at its own authored level', () => {
    const doc = world()
    doc.rooms.push(room('west', rect(1000, 2000, 4000, 4000), 500), room('east', rect(4400, 2000, 7000, 4000), 2500))
    const t = createTerrainProvider(filterWorldForAudience(doc, 'player'))
    expect(t.getHeightAt(4, 3)).toBe(0.5)
    expect(t.getHeightAt(4.4, 3)).toBe(2.5)
    const before = t.getHeightAt(4.19999, 3), after = t.getHeightAt(4.20001, 3)
    expect(after).toBeGreaterThan(before)
    expect(after - before).toBeLessThan(0.001)
    doc.rooms.reverse()
    expect(createTerrainProvider(filterWorldForAudience(doc, 'player')).getHeightAt(4.2, 3)).toBeCloseTo(t.getHeightAt(4.2, 3))
  })

  it('resolves authored terrace priorities and water beds, permits wading and bridges, and keeps underwater roads impassable', () => {
    const doc = world()
    doc.terrainAreas.push(area('hill', 'ground', rect(1000, 1000, 10000, 8500), 1800),
      area('shelf', 'ground', rect(2000, 2000, 4500, 7000), 600, 2),
      area('river', 'water', rect(5000, 0, 7000, 10000), -900),
      area('shallows', 'water', rect(9500, 1000, 10500, 3000), -120))
    doc.paths.push(path('crossing', 'bridge', [p(4000, 4000), p(8000, 4000)], { elevationMm: 1200 }),
      path('trail', 'road', [p(4000, 6000), p(8000, 6000)]),
      path('sunken', 'bridge', [p(4000, 1000), p(8000, 1000)], { elevationMm: -2000 }))
    doc.rooms.push(room('jetty', rect(5400, 7500, 6400, 8500), 300, 'basalt-floor'))
    const t = createTerrainProvider(filterWorldForAudience(doc, 'player'))
    expect(t.getGroundHeightAt(1.5, 3)).toBe(1.8)
    expect(t.getGroundHeightAt(3, 3)).toBe(0.6)
    expect(t.getSurfaceType(3, 3)).toBe('stone')
    expect(t.getSurfaceType(11, 9)).toBe('ground')
    expect(t.getSurfaceType(6, 2)).toBe('water')
    expect(t.getHeightAt(6, 2)).toBe(-0.9)
    expect(t.isInsidePlayable(6, 2)).toBe(false)
    expect(t.isInsidePlayable(6, 1)).toBe(false)
    expect(t.getSurfaceType(6, 4)).toBe('bridge')
    expect(t.getHeightAt(6, 4)).toBe(1.2)
    expect(t.getGroundHeightAt(6, 4)).toBe(-0.9)
    expect(t.isInsidePlayable(6, 4)).toBe(true)
    expect(t.getSurfaceType(6, 6)).toBe('road')
    expect(t.isInsidePlayable(6, 6)).toBe(false)
    expect(t.isInsidePlayable(10, 2)).toBe(true)
    expect(t.getSurfaceType(6, 8)).toBe('stone')
    expect(t.getHeightAt(6, 8)).toBe(0.3)
    expect(t.isInsidePlayable(6, 8)).toBe(true)
    expect(t.getHeightAt(7.5, 4)).toBe(1.8)
  })

  it('matches tread heights and bent ramp chainage from end to end, and avoids path bounding-box shortcuts', () => {
    const doc = world()
    doc.paths.push(path('steps', 'stairs', [p(1000, 2000), p(5000, 2000)], { stepCount: 4 }),
      path('ramp', 'ramp', [p(1000, 4000), p(4000, 4000), p(4000, 7000)], { fromElevationMm: 200, toElevationMm: 1400 }),
      path('descending', 'stairs', [p(6000, 8000), p(10000, 8000)], { fromElevationMm: 1500, toElevationMm: 0, stepCount: 3 }),
      path('empty', 'bridge', [p(9000, 0), p(9000, 0)], { elevationMm: 6000 }))
    const t = createTerrainProvider(filterWorldForAudience(doc, 'gm'))
    expect([1.2, 2.2, 3.2, 4.2, 5].map(x => t.getHeightAt(x, 2))).toEqual([0, 0.4, 0.8, 1.2, 1.2])
    expect(t.getGroundHeightAt(4.2, 2)).toBe(0)
    expect(t.getSurfaceType(4, 2.5)).toBe('stairs')
    expect(t.getHeightAt(4, 2.501)).toBe(0)
    expect(t.getHeightAt(5.001, 2)).toBe(0)
    expect(t.getHeightAt(2.5, 4)).toBeCloseTo(0.5)
    expect(t.getHeightAt(4, 4)).toBeCloseTo(0.8)
    expect(t.getHeightAt(4, 5.5)).toBeCloseTo(1.1)
    expect(t.getHeightAt(4, 7)).toBeCloseTo(1.4)
    const n = t.getNormalAt(4, 5.5)
    expect(n.z / n.y).toBeCloseTo(-0.2)
    expect(t.getHeightAt(2.5, 5.5)).toBe(0)
    expect([6, 8, 10].map(x => t.getHeightAt(x, 8))).toEqual([1.5, 0.75, 0])
    expect(t.getSurfaceType(9, 0)).toBe('ground')
  })
})

function opening(id: string, centerOffsetMm: number, patch: Partial<OpeningV2> = {}): OpeningV2 {
  return { id, wallId: 'facade', kind: 'door', centerOffsetMm, widthMm: 1000, heightMm: 2100, sillMm: 0,
    state: 'open', locked: false, secret: false, revealed: false, ...patch }
}

function wall(id: string, startMm: PointMm, endMm: PointMm, patch: Partial<WallV2> = {}): WallV2 {
  return { id, startMm, endMm, floorId: 'ground', elevationMm: 0, heightMm: 2800, thicknessMm: 200, style: 'ruins-stone',
    roomIds: [], blocksSight: true, blocksMovement: true, openings: [], ...patch }
}

function prop(id: string, positionMm: PointMm, patch: Partial<PropV2> = {}): PropV2 {
  return { id, positionMm, name: id, floorId: 'ground', category: 'trestle-table', volumeKind: 'table', layer: 'object',
    sizeMm: { width: 2000, depth: 500, height: 800 }, rotationDeg: 0, elevationMm: 0, visibility: 'public', ...patch }
}

describe('WorldKit collider compilation', () => {
  it('leaves an exact walkable doorway while closed, locked, secret and window spans block movement', () => {
    const doc = world()
    doc.walls.push(wall('facade', p(1000, 2000), p(12000, 2000), { elevationMm: 500, openings: [
      opening('window', 10000, { kind: 'window' }), opening('locked', 7000, { locked: true }),
      opening('walkthrough', 2000), opening('secret', 9000, { secret: true }),
      opening('closed', 5000, { state: 'closed', sillMm: 100, widthMm: 800, heightMm: 2000 }),
    ] }), wall('paint', p(0, 4000), p(10000, 4000), { blocksMovement: false }))
    for (const audience of ['gm', 'player'] as const) {
      const boxes = compileColliders(filterWorldForAudience(doc, audience))
      const at = (x: number, z = 2) => boxes.filter(b => containsXZ(b, x, z))
      expect([2.501, 3, 3.499].flatMap(x => at(x))).toEqual([])
      expect(at(2.49)[0].tag).toBe('wall')
      expect(at(3.51)[0].tag).toBe('wall')
      expect(at(6)).toEqual([expect.objectContaining({ kind: 'solid', tag: 'door', minX: 5.6, maxX: 6.4, minY: 0.6, maxY: 2.6 })])
      expect(at(8)[0].tag).toBe('door')
      expect(at(10)[0].tag).toBe('wall')
      expect(at(11)[0].tag).toBe('wall')
      expect(at(6, 4)).toEqual([])
    }
  })

  it('subdivides diagonal wall strips around their measured open door without blocking either side of the room', () => {
    const doc = world()
    doc.walls.push(wall('facade', p(0, 0), p(8000, 8000), { openings: [opening('diagonal-door', 4000 * Math.SQRT2)] }))
    const boxes = compileColliders(filterWorldForAudience(doc, 'player'))
    expect(boxes.length).toBeGreaterThan(10)
    expect(boxes.every(box => box.maxX - box.minX < 0.5 && box.maxZ - box.minZ < 0.5)).toBe(true)
    expect(boxes.some(box => containsXZ(box, 2, 2))).toBe(true)
    expect(boxes.some(box => containsXZ(box, 4, 4))).toBe(false)
    expect(boxes.some(box => containsXZ(box, 2, 5))).toBe(false)
  })

  it('builds ascending treads and ramp steps meeting the landings, and leaves space below bridge decks', () => {
    const doc = world()
    doc.paths.push(path('flight', 'stairs', [p(1000, 2000), p(5000, 2000)], { stepCount: 4 }),
      path('ramp', 'ramp', [p(1000, 4000), p(4000, 4000), p(4000, 7000)], { fromElevationMm: 200, toElevationMm: 1400 }),
      path('bridge', 'bridge', [p(2000, 9000), p(7000, 9000)], { elevationMm: 1800 }),
      path('road', 'road', [p(0, 0), p(2000, 0)]))
    const view = filterWorldForAudience(doc, 'player'), boxes = compileColliders(view), terrain = createTerrainProvider(view)
    expect(boxes.every(box => box.kind === 'platform')).toBe(true)
    const steps = boxes.filter(box => box.tag === 'stairs')
    expect(steps.map(box => box.maxY)).toEqual([0, 0.4, 0.8, 1.2])
    for (const box of steps) expect(terrain.getHeightAt((box.minX + box.maxX) / 2, 2)).toBe(box.maxY)
    const ramp = boxes.filter(box => box.tag === 'ramp')
    expect(ramp.length).toBeGreaterThan(5)
    expect(ramp[0].maxY).toBe(0.2)
    expect(ramp.at(-1)!.maxY).toBe(1.4)
    for (let i = 1; i < ramp.length; i++) {
      expect(ramp[i].maxY).toBeGreaterThanOrEqual(ramp[i - 1].maxY)
      expect(ramp[i].maxY - ramp[i - 1].maxY).toBeLessThanOrEqual(0.181)
    }
    expect(ramp.some(box => containsXZ(box, 2, 6))).toBe(false)
    const bridge = boxes.filter(box => box.tag === 'bridge' && containsXZ(box, 4, 9))
    expect(bridge.length).toBeGreaterThan(0)
    expect(bridge.every(box => box.maxY === terrain.getHeightAt(4, 9) && box.minY === 1.7)).toBe(true)
  })

  it('retains concave terrace footprints, cuts out water and room slabs, and skips low ground', () => {
    const doc = world()
    doc.terrainAreas.push(area('ledge', 'ground', [p(1000, 1000), p(9000, 1000), p(9000, 3000), p(4000, 3000), p(4000, 8000), p(1000, 8000)], 800),
      area('pool', 'water', rect(2000, 4000, 3000, 5000), -800), area('low', 'ground', rect(9500, 2000, 11000, 7000), 150))
    doc.rooms.push(room('recess', rect(1500, 6000, 3000, 7000), 250))
    const boxes = compileColliders(filterWorldForAudience(doc, 'gm'))
    const tagsAt = (x: number, z: number) => boxes.filter(box => containsXZ(box, x, z)).map(box => box.tag)
    expect(tagsAt(8.5, 2)).toContain('terrace')
    expect(tagsAt(3.5, 7.5)).toContain('terrace')
    expect(tagsAt(8, 6)).toEqual([])
    expect(tagsAt(2.5, 4.5)).toEqual([])
    expect(tagsAt(2.5, 6.5)).toEqual(['floor'])
    expect(tagsAt(10, 5)).toEqual([])
    expect(boxes.filter(box => box.tag === 'terrace').every(box => box.minY === 0 && box.maxY === 0.8)).toBe(true)
  })

  it('keeps terrace boxes out of the smooth approach to a lower room doorway, including a custom foundation width', () => {
    const doc = world()
    doc.terrainAreas.push(area('high', 'ground', rect(1000, 1000, 11000, 9000), 1600))
    doc.rooms.push(room('sunken', rect(5000, 4000, 7000, 6000), 0))
    const view = filterWorldForAudience(doc, 'gm')
    for (const foundationBlendM of [0, 0.5, 1]) {
      const terrain = createTerrainProvider(view, { foundationBlendM })
      const terraces = compileColliders(view, { terrain }).filter(box => box.tag === 'terrace')
      const x = 5 - Math.max(0.05, foundationBlendM / 2)
      expect(terraces.some(box => containsXZ(box, x, 5))).toBe(foundationBlendM === 0)
      expect(terraces.some(box => containsXZ(box, 3, 5))).toBe(true)
      if (foundationBlendM > 0) expect(terrain.getHeightAt(x, 5)).toBeCloseTo(0.8)
    }
  })

  it('grounds rotated, scaled solid props on the walkable surface in either frame and emits only finite ordered boxes', () => {
    const doc = world({ x: -2000, y: 3000, width: 12000, height: 10000 }), position = p(2000, 7000)
    doc.paths.push(path('high', 'bridge', [p(1000, 7000), p(4000, 7000)], { elevationMm: 1600 }))
    doc.props.push(prop('table', position, { rotationDeg: 90, scale: 1.5, elevationMm: 500 }),
      prop('boulder', p(1000, 4000), { category: 'boulder', volumeKind: 'rock', scale: 0.5 }),
      prop('private', position, { visibility: 'gm' }), prop('decorative', position, { isDecoration: true }),
      prop('flat', position, { volumeKind: 'flat' }), prop('ground', position, { layer: 'ground' }), prop('short', position, { scale: 0.4 }))
    const view = filterWorldForAudience(doc, 'player'), absolute = compileColliders(view)
    const terrain = createTerrainProvider(view, { centered: true }), getHeightAt = vi.fn(terrain.getHeightAt)
    const centered = compileColliders(view, { centered: true, terrain: { ...terrain, getHeightAt } })
    expect(getHeightAt.mock.calls).toEqual([[-2, -1], [-3, -4]])
    const props = centered.filter(box => box.tag === 'prop')
    expect(props).toHaveLength(2)
    expect(props[0]).toMatchObject({ kind: 'solid', minX: -2.375, maxX: -1.625, minZ: -2.5, maxZ: 0.5, minY: 1.6, maxY: 2.8 })
    expect(props[1]).toMatchObject({ minY: 0, maxY: 0.4 })
    expect(new Set(centered.map(box => box.id)).size).toBe(centered.length)
    for (const [i, box] of centered.entries()) {
      const original = absolute[i]
      expect(box.id).toBe(original.id)
      expect(box.minX).toBeCloseTo(original.minX - 4)
      expect(box.maxZ).toBeCloseTo(original.maxZ - 8)
      expect(box.maxY).toBe(original.maxY)
      expect([box.minX, box.maxX, box.minY, box.maxY, box.minZ, box.maxZ].every(Number.isFinite)).toBe(true)
      expect(box.minX).toBeLessThan(box.maxX)
      expect(box.minY).toBeLessThan(box.maxY)
      expect(box.minZ).toBeLessThan(box.maxZ)
    }
  })
})
