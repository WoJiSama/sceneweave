import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createNaturalSurface, filterWorldForAudience, parseWorldBlueprint, serializeWorldBlueprint, WorldStore,
  type NaturalSurfaceStrokeV2, type PointMm, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import {
  createEmptyHeightfield, createNaturalField, createNaturalRelief, createTerrainProvider, decodeHeightfieldRle, encodeHeightfieldRle,
  sampleHeightfieldMm, usesNaturalSurfaceColor,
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

  it('uses floor-relative prop contact, clear campsites, and rounded tree roots', () => {
    const doc = fieldWorld()
    doc.floors[0].elevationMm = 5000
    doc.terrainAreas[0].elevationMm = 5000
    doc.floors[0].heightfield = constantHeight(doc, -850)
    doc.props.push(prop('campfire', { x: 4500, y: 5500 }, { elevationMm: 5000 }),
      prop('tent', { x: 7500, y: 5500 }, { elevationMm: 5000, sizeMm: { width: 2400, depth: 2200, height: 1500 } }),
      prop('pine-tree', { x: 13000, y: 5500 }, { elevationMm: 5000, sizeMm: { width: 4000, depth: 4000, height: 5200 } }),
      prop('tent', { x: 20500, y: 5500 }, { id: 'aloft', elevationMm: 5800 }))
    const field = createNaturalField(filterWorldForAudience(doc, 'player'))
    expect(field.sample(4500, 5500).grass).toBe(0)
    expect(field.sample(8300, 6200).grass).toBe(0)
    expect(field.sample(3500, 5500).wear).toBeGreaterThan(field.sample(2800, 5500).wear)
    expect(field.sample(9000, 5500).wear).toBeGreaterThan(field.sample(9700, 5500).wear)
    expect(field.sample(13000, 5500).wear).toBeGreaterThan(field.sample(14500, 7000).wear)
    expect(field.sample(13000, 5500).grass).toBeGreaterThan(0)
    expect(field.sample(20500, 5500).grass).toBeGreaterThan(0)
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
