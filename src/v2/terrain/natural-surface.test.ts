import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createNaturalSurface, filterWorldForAudience, parseWorldBlueprint, serializeWorldBlueprint, WorldStore,
  type NaturalSurfaceStrokeV2, type PointMm, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import {
  createEmptyHeightfield, createNaturalField, createNaturalRelief, createTerrainProvider, decodeHeightfieldRle, encodeHeightfieldRle,
  createFluidProfile, grassBend, grassPhase, grassWave, groundRain, groundWind, isWindTree, measureFluidBridgeDeckMm, paintFluidBankOverride, sampleHeightfieldMm,
  treeBend, treeRootShade, usesNaturalSurfaceColor, naturalChanges, propContactChanges,
} from './index.js'

function rect(x: number, y: number, width: number, height: number): PointMm[] {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

function fieldWorld() {
  const doc = createBlankWorld({ widthMm: 30000, heightMm: 24000 })
  doc.floors[0].nature = createNaturalSurface()
  return doc
}

function wildernessWorld() {
  const url = new URL('../../../public/assets/home-scenes/projects/wilderness.sceneweave2.zip', import.meta.url)
  return parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
}

function constantHeight(doc: WorldDocumentV2, elevationMm: number) {
  const floor = doc.floors[0]
  const hf = createEmptyHeightfield(floor.boundsMm, 1000)
  return { ...hf, rleMm: [hf.cols * hf.rows, elevationMm] }
}

const prop = (category: PropV2['category'], positionMm: PointMm, patch?: Partial<PropV2>): PropV2 => ({
  id: category, category, name: category, floorId: 'ground', layer: 'object', visibility: 'public', elevationMm: 0,
  rotationDeg: 0, positionMm, sizeMm: { width: 1200, depth: 1200, height: 750 }, ...patch,
})

describe('natural surface sampling', () => {
  it('moves a gust along the authored map axis and handles the origin and calm weather', () => {
    const grass = createNaturalSurface().grass
    const wind = groundWind(grass, { angle: 90 - grass.windAngleDeg, strength: 125, sway: 0, motes: 0 })
    expect(wind.x).toBeCloseTo(0)
    expect(wind.y).toBeCloseTo(1.25)
    const before = grassPhase(4900, -500, wind)
    const after = grassPhase(4900, 500, wind)
    expect(after - before).toBeCloseTo(grassWave.frequency)
    expect(grassBend(before, grass.gust, 0)).toBeCloseTo(grassBend(after, grass.gust, grassWave.frequency / grassWave.speed))
    expect(grassPhase(4500, -1900, { x: 0, y: 0 })).toBe(0)
  })

  it('carries the same gust through trees in either direction, with a short extra delay for tall crowns', () => {
    const transit = grassWave.frequency / grassWave.speed
    for (const direction of [-1, 1]) {
      const wind = { x: direction * 1.2, y: 0 }
      const first = grassPhase(2500, 7000, wind)
      const second = grassPhase(2500 + direction * 1000, 7000, wind)
      for (let t = 0; t < 8; t += 0.25) {
        const bend = treeBend(first, t, 2000, 0.6)
        expect(treeBend(second, t + transit, 2000, 0.6)).toBeCloseTo(bend, 8)
        expect(treeBend(first, t + 0.15, 5000, 0.6)).toBeCloseTo(bend, 8)
        expect(Math.abs(bend)).toBeLessThan(0.06)
      }
    }
    const pine = prop('pine-tree', { x: 500, y: 600 })
    expect(isWindTree(pine)).toBe(true)
    expect(isWindTree({ ...pine, category: 'generic', volumeKind: 'tree' })).toBe(true)
    expect(isWindTree({ ...pine, volumeKind: 'flat' })).toBe(false)
    expect(isWindTree({ ...pine, token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } })).toBe(false)
  })

  it('keeps trunk contacts on a coarse floor under a bounded budget without exposing invisible trees', () => {
    const doc = createBlankWorld({ widthMm: 650000, heightMm: 650000 })
    const pine = prop('pine-tree', { x: 30500, y: 70500 }, {
      layer: 'canopy', sizeMm: { width: 3200, depth: 2800, height: 5350 },
    })
    doc.layers = [{ id: 'off', name: 'hidden', order: 0, visible: false, locked: false }]
    doc.props = [pine, { ...pine, id: 'gm', visibility: 'gm', positionMm: { x: 50500, y: 70500 } },
      { ...pine, id: 'hidden', layerId: 'off', positionMm: { x: 60500, y: 70500 } },
      { ...pine, id: 'raised', elevationMm: 500, positionMm: { x: 80500, y: 70500 } }]
    function sample(audience: 'gm' | 'player') {
      const { values, width, height } = treeRootShade(filterWorldForAudience(doc, audience))!
      expect(values.length).toBeLessThanOrEqual(2048 ** 2)
      return (x: number) => values[Math.floor(70500 * height / 650000) * width + Math.floor(x * width / 650000)]
    }
    const gm = sample('gm'), player = sample('player')
    expect(gm(30500)).toBeGreaterThan(200)
    expect(gm(50500)).toBeGreaterThan(200)
    expect(player(30500)).toBe(gm(30500))
    expect(player(50500)).toBe(0)
    expect(gm(60500)).toBe(0)
    expect(gm(80500)).toBe(0)
    pine.positionMm.x += 3000
    const moved = sample('player')
    expect(moved(30500)).toBe(0)
    expect(moved(33500)).toBeGreaterThan(200)
  })

  it('limits rain to exposed natural ground and restores automatic wetness when local paint is erased', () => {
    const store = new WorldStore(fieldWorld())
    store.addRoom({ floorId: 'ground', polygonMm: rect(4000, 4200, 3100, 3200), visibility: 'public' })
    const doc = parseWorldBlueprint(serializeWorldBlueprint(store.getSnapshot()))
    const field = () => createNaturalField(filterWorldForAudience(doc, 'player'))
    const patch = { pointsMm: [{ x: 10000, y: 5500 }], radiusMm: 800, strength: 1 }
    const exposed = () => field().sample(10000, 5500)
    const before = exposed()
    expect(before.rainExposure * groundRain('rain')).toBeGreaterThan(0.2)
    expect(groundRain('clear')).toBe(0)
    expect(field().sample(5400, 5500)).toMatchObject({ rainExposure: 0, grass: 0 })
    expect(field().sample(3830, 5500).wear).toBeGreaterThan(field().sample(3100, 5500).wear)
    const strokes = doc.floors[0].nature!.strokes
    strokes.push({ ...patch, kind: 'wetness', value: 0 })
    expect(exposed()).toMatchObject({ wetness: 0, rainExposure: 0 })
    strokes.push({ ...patch, kind: 'erase' })
    expect(exposed()).toEqual(before)
    strokes.push({ ...patch, kind: 'lock' })
    expect(exposed().rainExposure).toBe(0)
  })

  it('carries a brushed rock bank onto the adjacent ground without recolouring the opposite shore', () => {
    const doc = fieldWorld()
    const pond = { ...doc.terrainAreas[0], id: 'pond', kind: 'water' as const, material: 'water-stream' as const,
      elevationMm: -500, priority: 2, polygonMm: rect(5000, 5000, 6000, 4000) }
    doc.terrainAreas.push(pond)
    const view = filterWorldForAudience(doc, 'gm')
    const original = createNaturalField(view)
    const patch = paintFluidBankOverride(createFluidProfile(view, pond)!, [{ x: 6800, y: 5000 }, { x: 9200, y: 5000 }],
      { bank: 'rock', wetness: 0, hard: true }, 460)!
    doc.terrainAreas[1].fluid = { liquid: 'water', mode: 'still', bank: 'auto', bankOverrides: [patch] }
    const painted = createNaturalField(filterWorldForAudience(doc, 'gm'))
    expect(painted.sample(8000, 4800).biomes.rock).toBeGreaterThan(0.45)
    expect(painted.sample(8000, 4500).wetness).toBeLessThan(original.sample(8000, 4500).wetness)
    expect(painted.sample(8000, 9200)).toEqual(original.sample(8000, 9200))
  })

  it('blends authored biomes, shores and slope with seasonal palettes', () => {
    const doc = fieldWorld()
    const base = doc.terrainAreas[0]
    doc.terrainAreas.push(
      { ...base, id: 'sand', priority: 1, material: 'ground-gravel', polygonMm: rect(3000, 4000, 3000, 3000) },
      { ...base, id: 'pond', kind: 'water', priority: 2, material: 'water-stream', elevationMm: -500, polygonMm: rect(12000, 9000, 4500, 5000) },
    )
    const full = createNaturalField(filterWorldForAudience(doc, 'player'))
    const free = full.sample(24500, 11000)
    expect(free.color).toMatch(/^#[0-9a-f]{6}$/)
    expect(free.grass).toBeGreaterThan(0.3)
    expect(full.sample(4500, 5000).biomes.sand).toBe(1)
    expect(full.sample(6300, 5000).biomes.sand).toBeGreaterThan(0.4)
    expect(full.sample(6300, 5000).biomes.sand).toBeLessThan(1)
    expect(full.sample(7400, 5000).biomes.sand).toBe(0)
    expect(full.sample(13500, 11000)).toMatchObject({ water: 1, grass: 0, wetness: 1 })
    const shore = full.sample(11800, 11000)
    expect(shore.wetness).toBeGreaterThan(free.wetness)
    expect(shore.biomes.sand).toBeGreaterThan(0.3)
    expect(usesNaturalSurfaceColor(base)).toBe(true)
    expect(usesNaturalSurfaceColor({ ...base, textureAssetId: 'texture' })).toBe(true)
    expect(usesNaturalSurfaceColor({ ...base, priority: 1, textureAssetId: 'texture' })).toBe(false)
    expect(usesNaturalSurfaceColor(doc.terrainAreas[2])).toBe(false)

    const snow = createNaturalSurface('meadow', 'winter')
    doc.floors[0].nature = snow
    const winter = createNaturalField(filterWorldForAudience(doc, 'player')).sample(24500, 11000)
    expect(winter.color).not.toBe(free.color)
    expect(snow.grass.density).toBeLessThan(createNaturalSurface().grass.density)

    const hf = constantHeight(doc, 0)
    doc.floors[0].heightfield = { ...hf, rleMm: encodeHeightfieldRle(Array.from({ length: hf.cols * hf.rows },
      (_, index) => (index % hf.cols) * 1200)) }
    const slope = createNaturalField(filterWorldForAudience(doc, 'player')).sample(24500, 11000)
    expect(slope.biomes.rock).toBeGreaterThan(winter.biomes.rock + 0.4)
    expect(slope.grass).toBeLessThan(winter.grass)
  })

  it('allows natural paint on a legacy blank placeholder and keeps authored indoor surfaces', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    const base = doc.terrainAreas[0]
    const surface = createNaturalSurface('sand')
    doc.floors[0].nature = surface
    doc.terrainAreas.push({ ...base, id: 'planks', priority: 1, fluidContact: 'rock', polygonMm: rect(3000, 5000, 3000, 3000) })
    const field = createNaturalField(filterWorldForAudience(doc, 'player'))
    expect(usesNaturalSurfaceColor(base)).toBe(true)
    expect(usesNaturalSurfaceColor({ ...base, textureAssetId: 'planks' })).toBe(false)
    expect(usesNaturalSurfaceColor(doc.terrainAreas[1])).toBe(false)
    expect(field.sample(10000, 5000)).toMatchObject({ indoor: 0, biomes: { meadow: 0 } })
    expect(field.sample(4500, 6000)).toMatchObject({ indoor: 1, grass: 0 })
  })

  it('applies soft ordered strokes, locks, unlocks and restoration without using global grass density', () => {
    const doc = fieldWorld()
    const nature = doc.floors[0].nature!
    const paint = { pointsMm: [{ x: 2500, y: 5000 }, { x: 8500, y: 5000 }], radiusMm: 1400, strength: 1 }
    const sample = () => createNaturalField(filterWorldForAudience(doc, 'player'))
    const natural = sample().sample(5000, 5000)
    nature.strokes.push({ ...paint, kind: 'biome', biome: 'sand' }, { ...paint, kind: 'lock' }, { ...paint, kind: 'biome', biome: 'snow' })
    expect(sample().sample(5000, 5000)).toMatchObject({ biomes: { sand: 1 }, locked: 1 })
    nature.strokes.push({ ...paint, kind: 'unlock' }, { ...paint, kind: 'wear', value: 0.1 }, { ...paint, kind: 'wetness', value: 0.4 },
      { ...paint, kind: 'grass', value: 1 })
    const withGrowth = sample().sample(5000, 5000)
    expect(withGrowth).toMatchObject({ wear: 0.1, wetness: 0.4, locked: 0 })
    expect(withGrowth.grass).toBeGreaterThan(0.7)
    nature.grass.density = 0
    expect(sample().sample(5000, 5000)).toEqual(withGrowth)
    expect(sample().sample(5000, 6000).biomes.sand).toBeGreaterThan(0)
    expect(sample().sample(5000, 6000).biomes.sand).toBeLessThan(1)
    nature.strokes.push({ ...paint, kind: 'erase' })
    const field = sample()
    expect(field.sample(5000, 5000)).toEqual(natural)
    const out = field.sample(0, 0)
    const weights = out.biomes
    expect(field.sample(5000, 5000, out)).toBe(out)
    expect(out).toEqual(natural)
    expect(out.biomes).toBe(weights)
    expect(Object.values(out.biomes).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1)
  })

  it('follows public door and bridge approaches and excludes unrevealed threshold extensions', () => {
    const doc = wildernessWorld()
    const base = doc.terrainAreas.find(area => area.kind === 'ground' && area.priority === 0 && !!area.textureAssetId)!
    expect(usesNaturalSurfaceColor(base)).toBe(true)
    doc.floors[0].nature = createNaturalSurface('sand')
    const field = createNaturalField(filterWorldForAudience(doc, 'player'))
    expect(field.sample(5000, 38000).biomes.sand).toBeGreaterThan(0.5)
    for (const [x, y] of [[30870, 20750], [30998, 20170], [38650, 20750], [38502, 21330], [19674, 17600], [19074, 17501]]) {
      expect(field.sample(x, y), `${x}, ${y}`).toMatchObject({ road: 1, grass: 0 })
    }
    for (const path of doc.paths) if (path.kind === 'bridge') path.visibility = 'gm'
    for (const wall of doc.walls) for (const opening of wall.openings) {
      opening.secret = true
      opening.revealed = false
    }
    const player = createNaturalField(filterWorldForAudience(doc, 'player'))
    for (const [x, y] of [[30998, 20170], [38502, 21330], [19074, 17501]]) {
      expect(player.sample(x, y).road, `${x}, ${y}`).toBeLessThan(1)
    }
  })

  it('exposes packed albedo for raster renderers without changing CSS colors', () => {
    const field = createNaturalField(filterWorldForAudience(fieldWorld(), 'gm'))
    const packed = field.samplePacked(7123, 8456)
    const css = field.sample(7123, 8456)
    expect(packed).toEqual({ ...css, color: Number.parseInt(css.color.slice(1), 16) })
    const next = field.sample(-300, 1846)
    expect(field.samplePacked(-300, 1846, packed)).toBe(packed)
    expect(packed).toEqual({ ...next, color: Number.parseInt(next.color.slice(1), 16) })
  })

  it.each([
    ['sand', 'spring', [0xa0875a, 0x92815d, 0x9b8964, 0x9c8356]],
    ['meadow', 'summer', [0x5e6d3d, 0x6a6c43, 0x707247, 0x5a693b]],
    ['snow', 'autumn', [0xb1b8b5, 0x9e998d, 0xa9a397, 0xacb5b2]],
    ['mud', 'winter', [0x6c6150, 0x7a725c, 0x807660, 0x685e4d]],
    ['rock', 'blight', [0x6b6864, 0x796e61, 0x817567, 0x676460]],
  ] as const)('preserves the %s palette in %s through painting, partial erasure and sample reuse', (biome, season, expected) => {
    const doc = fieldWorld()
    doc.floors[0].nature = { ...createNaturalSurface(), biome, season, seed: 4090, strokes: [
      { kind: 'biome', biome: 'mud', strength: .5, radiusMm: 2200, pointsMm: [{ x: 4400, y: 4300 }] },
      { kind: 'erase', strength: .45, radiusMm: 1200, pointsMm: [{ x: 5090, y: 4400 }] },
    ] }
    const field = createNaturalField(filterWorldForAudience(doc, 'gm'))
    const sample = field.samplePacked(0, 0)
    expect([[0, 0], [4900, 4500], [5222, 5541], [-340, 1000]].map(([x, y]) =>
      field.samplePacked(x, y, sample).color)).toEqual(expected)
  })

  it('preserves contact samples across dense forest cells, negative coordinates and oversized props', () => {
    const doc = fieldWorld()
    doc.props = [
      prop('pine-tree', { x: -4000, y: 0 }, { layer: 'canopy', rotationDeg: 48 }),
      prop('campfire', { x: 3930, y: 4110 }),
      prop('boulder', { x: 17500, y: 13000 }, { sizeMm: { width: 21000, depth: 12400, height: 800 }, rotationDeg: 28 }),
    ]
    const sparse = createNaturalField(filterWorldForAudience(doc, 'gm'))
    for (let i = 0; i < 540; i++) doc.props.push(prop('pine-tree', { x: 24000 + i % 10, y: 23000 }, { id: 'pine' + i }))
    const dense = createNaturalField(filterWorldForAudience(doc, 'gm'))
    for (const [x, y] of [[-4000, 0], [-3999, -2], [3700, 4096], [4100, 3980], [16100, 12000], [12000, 10900], [0, 0]]) {
      expect(dense.sample(x, y)).toEqual(sparse.sample(x, y))
    }
  })

  it('keeps local stamp repairs off bridges, the horizon and both ends of a shore move', () => {
    const doc = fieldWorld()
    doc.terrainAreas.push({ id: 'water', kind: 'water', material: 'water-stream', polygonMm: rect(0, 0, 3000, 3000),
      elevationMm: 0, floorId: doc.floors[0].id, priority: 1, visibility: 'public' })
    doc.environment.stageMode = 'landscape'
    const base = filterWorldForAudience(doc, 'gm')
    const stamp = (x: number, category: PropV2['category'] = 'boulder') => ({ ...base, props: [prop(category, { x, y: 3000 })] })
    const land = stamp(18000), bank = stamp(3400)
    expect(propContactChanges(base, land)).toHaveLength(1)
    expect(propContactChanges(land, stamp(22000))).toHaveLength(2)
    expect(propContactChanges(land, bank)).toBeUndefined()
    expect(propContactChanges(bank, land)).toBeUndefined()
    expect(propContactChanges(land, stamp(29800))).toBeUndefined()
    expect(propContactChanges(base, stamp(18000, 'bridge-rail'))).toBeUndefined()
    expect(propContactChanges(land, { ...base, audience: 'player' })).toBeUndefined()
  })

  it('clears both ends of a stone move and does not flatten grass under airborne props', () => {
    const doc = fieldWorld()
    doc.props.push(prop('boulder', { x: 5000, y: 5000 }))
    const first = filterWorldForAudience(doc, 'gm')
    doc.props = [{ ...doc.props[0], positionMm: { x: 12000, y: 8500 } }]
    const last = filterWorldForAudience(doc, 'gm')
    expect(naturalChanges(first, last)).toHaveLength(2)
    expect(createNaturalField(first).sample(5000, 5000).grass).toBe(0)
    expect(createNaturalField(last).sample(5000, 5000).grass).toBeGreaterThan(0)
    expect(createNaturalField(last).sample(12000, 8500).grass).toBe(0)
    doc.props = [{ ...doc.props[0], elevationMm: 1400 }]
    expect(createNaturalField(filterWorldForAudience(doc, 'gm')).sample(12000, 8500).grass).toBeGreaterThan(0)
    expect(naturalChanges(first, filterWorldForAudience(doc, 'player'))).toBeUndefined()
  })

  it('invalidates the cells sharing sculpted vertices, including clamped edges and undo to a flat floor', () => {
    const doc = fieldWorld()
    const flat = filterWorldForAudience(doc, 'gm')
    const field = { ...createEmptyHeightfield({ x: 4000, y: 2000, width: 6000, height: 4000 }), rleMm: [17, 0, 1, 450, 17, 0] }
    doc.floors[0].heightfield = field
    doc.floors[0].implicitWaterLevel = 'inset'
    const raised = filterWorldForAudience(doc, 'gm')
    const cells = [{ x: 6000, y: 3000, width: 2000, height: 2000 }]
    expect(naturalChanges(flat, raised)).toEqual(cells)
    expect(naturalChanges(raised, flat)).toEqual(cells)
    const stamped = { ...raised, floor: { ...raised.floor, terrainLandforms: [] } }
    expect(naturalChanges(flat, stamped)).toEqual(cells)
    expect(naturalChanges(stamped, flat)).toEqual(cells)
    field.rleMm = [1, 750, 16, 0, 1, 450, 17, 0]
    expect(naturalChanges(raised, filterWorldForAudience(doc, 'gm'))).toEqual([{ x: 0, y: 0, width: 5000, height: 3000 }])
    field.rleMm = [17, 0, 1, 450, 16, 0, 1, -400]
    expect(naturalChanges(raised, filterWorldForAudience(doc, 'gm'))).toEqual([{ x: 9000, y: 5000, width: 21000, height: 19000 }])
    field.cellSizeMm = 500
    expect(naturalChanges(raised, filterWorldForAudience(doc, 'gm'))).toBeUndefined()
  })

  it('bounds local surface paint in both directions and drops cached samples across settings, masks and floors', () => {
    const doc = fieldWorld()
    const view = () => filterWorldForAudience(doc, 'gm')
    const start = view()
    const nature = doc.floors[0].nature!
    nature.strokes.push({ kind: 'biome', biome: 'mud', pointsMm: [{ x: 2400, y: 3000 }, { x: 5600, y: 7200 }], radiusMm: 600, strength: 1 })
    const painted = view()
    expect(naturalChanges(start, painted)).toEqual([{ x: 1800, y: 2400, width: 4400, height: 5400 }])
    expect(naturalChanges(painted, start)).toEqual(naturalChanges(start, painted))
    expect(naturalChanges(painted, { ...painted, floor: { ...painted.floor, id: 'other' } })).toBeUndefined()
    expect(naturalChanges(painted, { ...painted, privacyMasks: [{ id: 'mask', floorId: painted.floor.id,
      outerMm: rect(0, 0, 3000, 3000), holesMm: [] }] })).toBeUndefined()
    nature.seed++
    expect(naturalChanges(painted, view())).toBeUndefined()
  })

  it('moves the attached rows of bridge rails with one reversible path translation', () => {
    const world = wildernessWorld()
    const store = new WorldStore(world)
    const bridge = world.paths.find(p => p.kind === 'bridge')!
    expect(store.movePath(bridge.id, { x: 0, y: -3000 })).toBe(true)
    const positions = (doc: WorldDocumentV2) => doc.props.filter(p => p.category === 'bridge-rail').map(p => p.positionMm.y)
    expect(positions(world)).toHaveLength(8)
    expect(positions(store.getSnapshot())).toEqual(positions(world).map(y => y - 3000))
    store.undo()
    expect(positions(store.getSnapshot())).toEqual(positions(world))
  })

  it('leaves only the new submerged piers disturbing the stream after moving a raised bridge', () => {
    const store = new WorldStore(wildernessWorld())
    const bridge = store.getSnapshot().paths.find(p => p.kind === 'bridge')!
    const piers = measureFluidBridgeDeckMm(bridge, () => undefined)!.piers
    const response = (doc: WorldDocumentV2, dy: number) => {
      const view = filterWorldForAudience(doc, 'player')
      const river = createFluidProfile(view, view.terrainAreas.find(a => a.kind === 'water')!)!
      return piers.map(({ centerMm: { x, y } }) => {
        const { obstacle01, flow } = river.sample(x, y + dy)
        const { wake01 } = river.sample(x + 430 * flow.x, y + dy + 430 * flow.y)
        return { obstacle01, wake01 }
      })
    }
    const before = response(store.getSnapshot(), 0)
    expect(before.every(s => s.obstacle01 === 1 && s.wake01 > 0.5)).toBe(true)
    store.movePath(bridge.id, { x: 0, y: -3000 })
    const moved = store.getSnapshot()
    const noRails = { ...moved, props: moved.props.filter(p => p.category !== 'bridge-rail') }
    expect(response(moved, 0)).toEqual(response(noRails, 0))
    expect(response(moved, 0).every(s => !s.obstacle01 && !s.wake01)).toBe(true)
    expect(response(moved, -3000).every(s => s.obstacle01 === 1 && s.wake01 > 0.5)).toBe(true)
    store.undo()
    expect(response(store.getSnapshot(), 0)).toEqual(before)
  })

  it('uses floor-relative prop contact, clear campsites, and rounded tree roots', () => {
    const doc = fieldWorld()
    doc.floors[0].elevationMm = 5000
    doc.terrainAreas[0].elevationMm = 5000
    doc.floors[0].heightfield = constantHeight(doc, -850)
    doc.props.push(prop('campfire', { x: 4500, y: 5500 }, { elevationMm: 5000 }),
      prop('tent', { x: 7500, y: 5500 }, { elevationMm: 5000, sizeMm: { width: 2400, depth: 2200, height: 1500 } }),
      prop('pine-tree', { x: 13000, y: 5500 }, { layer: 'canopy', elevationMm: 5000, sizeMm: { width: 4000, depth: 4000, height: 5200 } }),
      prop('tent', { x: 20500, y: 5500 }, { id: 'aloft', elevationMm: 5800 }))
    const field = createNaturalField(filterWorldForAudience(doc, 'player'))
    expect(field.sample(4500, 5500).grass).toBe(0)
    expect(field.sample(8300, 6200).grass).toBe(0)
    expect(field.sample(3500, 5500).wear).toBeGreaterThan(field.sample(2800, 5500).wear)
    expect(field.sample(9000, 5500).wear).toBeGreaterThan(field.sample(9700, 5500).wear)
    expect(field.sample(13000, 5500).wear).toBeGreaterThan(field.sample(14500, 7000).wear)
    expect(field.sample(13000, 5500).grass).toBeGreaterThan(0)
    expect(field.sample(20500, 5500).grass).toBeGreaterThan(0)
    doc.props[2].visibility = 'gm'
    const hidden = createNaturalField(filterWorldForAudience(doc, 'player'))
    expect(hidden.sample(13000, 5500).wear).toBeLessThan(field.sample(13000, 5500).wear)
    expect(hidden.sample(14500, 5500)).toEqual(field.sample(14500, 5500))
  })

  it('exposes a continuous worn ground mixture outside a road footprint', () => {
    const doc = fieldWorld()
    doc.paths.push({ id: 'track', floorId: 'ground', kind: 'road', material: 'path-gravel', visibility: 'public',
      widthMm: 2000, elevationMm: 0, centerlineMm: [{ x: 1000, y: 6000 }, { x: 15000, y: 6000 }] })
    const field = createNaturalField(filterWorldForAudience(doc, 'player'))
    const track = field.sample(5000, 7000)
    const shoulder = field.sample(5000, 7275)
    const meadow = field.sample(5000, 8100)
    expect(track.road).toBe(1)
    expect(shoulder.road).toBeGreaterThan(0)
    expect(meadow.road).toBe(0)
    expect(shoulder.biomes.mud).toBeGreaterThan(meadow.biomes.mud)
    expect(shoulder.wear).toBeGreaterThan(meadow.wear)
    expect(shoulder.grass).toBeGreaterThan(track.grass)
    expect(shoulder.grass).toBeLessThan(meadow.grass)
  })
})

describe('natural relief', () => {
  it('writes seeded height, keeps structure and bank profiles, honors locks and stays an undoable world edit', () => {
    const doc = fieldWorld()
    const base = doc.terrainAreas[0]
    doc.terrainAreas.push({ ...base, id: 'pond', kind: 'water', material: 'water-stream', elevationMm: -650, priority: 2,
      polygonMm: rect(21000, 14000, 3800, 6100) })
    doc.paths.push({ id: 'road', floorId: base.floorId, kind: 'road', centerlineMm: [{ x: 10000, y: 10000 }, { x: 17500, y: 10000 }],
      widthMm: 1800, elevationMm: 0, material: 'path-gravel', visibility: 'public' })
    doc.paths.push({ id: 'bridge', floorId: base.floorId, kind: 'bridge', centerlineMm: [{ x: 20000, y: 17000 }, { x: 26000, y: 17000 }],
      widthMm: 1800, elevationMm: 0, material: 'bridge-timber', visibility: 'public' })
    doc.floors[0].heightfield = constantHeight(doc, 270)
    const lock = { kind: 'lock', pointsMm: [{ x: 2600, y: 21100 }], radiusMm: 1250, strength: 1 } satisfies NaturalSurfaceStrokeV2
    doc.floors[0].nature!.strokes.push(lock)
    const store = new WorldStore(doc)
    expect(store.addRoom({ floorId: base.floorId, polygonMm: rect(3000, 2500, 3500, 3900) })).toBeTruthy()
    const playerView = () => filterWorldForAudience(store.getSnapshot(), 'player')
    const hill = createNaturalRelief(playerView(), 1500, 6900)
    expect(createNaturalRelief(playerView(), 1500, 6900)).toEqual(hill)
    const read = (x: number, y: number) => sampleHeightfieldMm(hill, x, y)
    for (const [x, y] of [[4200, 4200], [3200, 6410], [13500, 10945], [26015, 17300], [21100, 13915], [2600, 21100]]) {
      expect(read(x, y), `${x}, ${y}`).toBe(270)
    }
    expect(new Set(decodeHeightfieldRle(hill)).size).toBeGreaterThan(100)
    expect(store.setFloorHeightfield(base.floorId, hill)).toBe(true)
    expect(createNaturalRelief(playerView(), 1500, 6900)).toEqual(hill)
    expect(store.setFloorHeightfield(base.floorId, createNaturalRelief(playerView(), 1500, 6900))).toBe(false)
    expect(parseWorldBlueprint(serializeWorldBlueprint(store.getSnapshot())).floors[0].heightfield).toEqual(hill)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toEqual(doc.floors[0].heightfield)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toEqual(hill)
  })

  it('levels visible thin props and tents while keeping surrounding slopes', () => {
    const doc = fieldWorld()
    doc.props.push(prop('campfire', { x: 5500, y: 5700 }, { volumeKind: 'flat' }),
      prop('tent', { x: 15000, y: 11500 }, { rotationDeg: 45, sizeMm: { width: 2500, depth: 2350, height: 1500 } }))
    const relief = createNaturalRelief(filterWorldForAudience(doc, 'player'), 2500, 5200)
    const heights = decodeHeightfieldRle(relief)
    const height = (x: number, y: number) => sampleHeightfieldMm(relief, x, y, heights)
    expect(height(4900, 5100)).toBe(height(5500, 5700))
    expect(height(6100, 6300)).toBe(height(5500, 5700))
    expect(height(15000, 13200)).toBe(height(15000, 11500))
    expect(height(13300, 11500)).toBe(height(15000, 11500))
    expect(new Set([height(2600, 5500), height(2400, 9500), height(23000, 18300)]).size).toBe(3)
  })

  it('preserves the campsite footprints alongside the existing wilderness path', () => {
    const doc = wildernessWorld()
    doc.floors[0].nature = createNaturalSurface()
    const view = filterWorldForAudience(doc, 'player')
    const relief = createNaturalRelief(view, 750, 12000)
    const next = { ...view, floor: { ...view.floor, heightfield: relief } }
    expect(createNaturalRelief(next, 750, 12000)).toEqual(relief)
    const terrain = createTerrainProvider(next)
    expect(terrain.getGroundHeightAt(30.87, 20.75)).toBe(0)
    const fixtures = next.props.filter(item => item.category === 'tent' || item.category === 'campfire')
    expect(fixtures.map(item => item.category)).toEqual(expect.arrayContaining(['tent', 'campfire']))
    for (const { positionMm: { x, y }, sizeMm: { width, depth }, rotationDeg } of fixtures) {
      const center = terrain.getGroundHeightAt(x / 1000, y / 1000)
      const angle = rotationDeg * Math.PI / 180
      const cos = Math.cos(angle), sin = Math.sin(angle)
      for (const u of [-width / 2, width / 2]) for (const v of [-depth / 2, depth / 2]) {
        const height = terrain.getGroundHeightAt((x + cos * u - sin * v) / 1000, (y + sin * u + cos * v) / 1000)
        expect(height).toBeCloseTo(center, 4)
      }
    }
  })

  it('keeps private buildings, water, paths and props from changing player color or stored relief', () => {
    const baseline = fieldWorld()
    const privateStore = new WorldStore(baseline)
    const secret = privateStore.addRoom({ floorId: 'ground', polygonMm: rect(4000, 4200, 3100, 3200), visibility: 'gm' })!
    const hidden = parseWorldBlueprint(serializeWorldBlueprint(privateStore.getSnapshot()))
    hidden.props.push(prop('tent', { x: 6200, y: 5300 }, { roomId: secret.roomId }),
      prop('campfire', { x: 15000, y: 13000 }, { visibility: 'gm' }))
    hidden.terrainAreas.push({ ...hidden.terrainAreas[0], id: 'private-water', visibility: 'gm', kind: 'water', material: 'water-stream',
      elevationMm: -550, priority: 2, polygonMm: rect(5000, 14000, 3000, 2600) })
    hidden.paths.push({ id: 'private-track', floorId: 'ground', kind: 'road', visibility: 'gm', material: 'path-gravel',
      widthMm: 1700, elevationMm: 0, centerlineMm: [{ x: 10000, y: 7000 }, { x: 16000, y: 7000 }] })
    const stripped = filterWorldForAudience(hidden, 'player')
    const view = filterWorldForAudience(baseline, 'player')
    const field = createNaturalField(view), secretField = createNaturalField(stripped)
    for (const [x, y] of [[4200, 5000], [6200, 5300], [15000, 13000], [6200, 14900], [12000, 7000]]) {
      expect(secretField.sample(x, y)).toEqual(field.sample(x, y))
    }
    expect(createNaturalRelief(stripped, 1400, 6500)).toEqual(createNaturalRelief(view, 1400, 6500))
    expect(() => createNaturalRelief(filterWorldForAudience(hidden, 'gm'), 1400, 6500)).toThrow('player-filtered')
  })

  it('derives an old auto-fit floor from public geometry when a mask makes the visible crop larger', () => {
    const doc = fieldWorld()
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.assets.trace = { id: 'trace', mimeType: 'image/png' }
    doc.floors[0].underlay = { assetId: 'trace', visibility: 'public', opacity: 0.5, boundsMm: { x: 0, y: 0, width: 15000, height: 9000 } }
    const store = new WorldStore(doc)
    const baseline = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(store.addRoom({ floorId: 'ground', visibility: 'gm', polygonMm: rect(46000, 45000, 3000, 3000) })).toBeTruthy()
    const filtered = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(filtered.boundsMm.width).toBeGreaterThan(baseline.boundsMm.width)
    expect(createNaturalRelief(filtered, 1200, 6300)).toEqual(createNaturalRelief(baseline, 1200, 6300))
  })

  it('generates distinct, bounded and repeatable relief across 200 seeds', () => {
    const doc = createBlankWorld({ widthMm: 4000, heightMm: 3000 })
    const view = filterWorldForAudience(doc, 'player')
    const surfaces = new Set<string>()
    for (let seed = 0; seed < 200; seed++) {
      view.floor.nature = { ...createNaturalSurface(), seed }
      const hf = createNaturalRelief(view, 1000, 5300)
      expect(createNaturalRelief(view, 1000, 5300)).toEqual(hf)
      const heights = decodeHeightfieldRle(hf)
      expect(Math.max(...heights)).toBeLessThanOrEqual(1000)
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(-1000)
      surfaces.add(hf.rleMm.join(','))
    }
    expect(surfaces.size).toBe(200)
  })

  it('keeps the generated height and palette stable for a saved seed', () => {
    const doc = createBlankWorld({ widthMm: 3000, heightMm: 3000 })
    doc.floors[0].nature = { ...createNaturalSurface(), seed: 42 }
    const view = filterWorldForAudience(doc, 'player')
    const heights = decodeHeightfieldRle(createNaturalRelief(view, 750, 5300))
    expect([...heights]).toEqual([64, 36, -4, -39, -72, -68, -63, -83, -262, -214, -150, -166, -313, -248, -180, -224])
    expect(createNaturalField(view).sample(1234, 2345).color).toBe('#667441')
  })
})
