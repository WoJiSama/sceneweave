import { describe, expect, it } from 'vitest'
import { createBlankWorld, createGroundSamplerMm, filterWorldForAudience, fluidBridgeProfilesChanged, WorldStore,
  type PointMm, type PropV2, type RoomV2, type TerrainAreaV2 } from '@sceneweave/core'
import { createTerrainProvider } from './provider.js'
import { compileColliders } from './colliders.js'
import { createFluidProfile } from './fluid.js'
import { naturalChanges } from './natural-contacts.js'

const rect = (x: number, y: number, right: number, bottom: number): PointMm[] =>
  [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]

function room(id: string, polygonMm: PointMm[], elevationMm: number): RoomV2 {
  return { id, floorId: 'ground', name: id, purpose: 'room', floorMaterial: 'stone-floor', visibility: 'public', polygonMm, elevationMm }
}

function fixture() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 12000 })
  doc.relations = { enabled: true, autoRoomFusion: false }
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 4000, cols: 2, rows: 2, rleMm: [1, 0, 1, 200, 1, 400, 1, 800] }
  const plateau: TerrainAreaV2 = { id: 'plateau', floorId: 'ground', kind: 'ground', polygonMm: rect(4700, 1000, 7600, 5500),
    elevationMm: 1250, material: 'ground-rock', priority: 3, visibility: 'public' }
  doc.terrainAreas.push(plateau, { ...plateau, id: 'top', priority: 4, elevationMm: 1550, polygonMm: rect(6300, 1100, 7000, 5300) },
    { ...plateau, id: 'pond', kind: 'water', priority: 1, elevationMm: -780, material: 'water-stream', polygonMm: rect(5400, 2400, 6300, 3500),
      fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: 295 } })
  doc.rooms.push(room('high', rect(8500, 2500, 10300, 5800), 1400), room('low', rect(10700, 2500, 12800, 5800), 400))
  return filterWorldForAudience(doc, 'gm')
}

describe('shared ground sampler', () => {
  it('retains diagonal edge contacts and corner blends when culling distant segments', () => {
    const v = fixture()
    const triangle = [{ x: 8000, y: 8000 }, { x: 13000, y: 8000 }, { x: 8000, y: 13000 }]
    v.rooms = [room('diagonal', triangle, 1800)]
    v.terrainAreas = [{ ...v.terrainAreas[0], id: 'slope', kind: 'ground', polygonMm: triangle }]
    const sample = createGroundSamplerMm(v, 500)
    const edge = { x: 10000, y: 11000 }
    expect(sample.roomAt(edge)?.id).toBe('diagonal')
    expect(sample.areaAt(edge)?.id).toBe('slope')
    expect(sample.areaAt({ x: 10001, y: 11000 })).toBeUndefined()
    expect(sample({ x: 7850, y: 7800 })).toBeCloseTo(1300, 6)
    expect(sample({ x: 7700, y: 7600 })).toBe(800)
    expect(createGroundSamplerMm(v, 0)(edge)).toBe(1800)
  })

  it('honors terrain priority, water bed elevation, furnished floors, sculpt samples and blended foundations', () => {
    const view = fixture()
    const sample = createGroundSamplerMm(view)
    expect(sample({ x: 2000, y: 2000 })).toBe(350)
    expect(sample({ x: 5000, y: 2000 })).toBe(1250)
    expect(sample({ x: 6400, y: 2100 })).toBe(1550)
    expect(sample({ x: 5800, y: 3000 })).toBe(-780)
    expect(sample({ x: 8500, y: 4500 })).toBe(1400)
    expect(sample({ x: 10800, y: 4500 })).toBe(400)
    expect(sample({ x: 10500, y: 4400 })).toBeGreaterThan(800)
    expect(sample({ x: 10500, y: 4400 })).toBeLessThan(900)
    expect(createGroundSamplerMm(view, 0)({ x: 10500, y: 4400 })).toBe(800)
  })

  it('matches centered and absolute terrain coordinates, including a non-default foundation distance', () => {
    const view = fixture()
    const options = { centered: true, foundationBlendM: .8 }
    const centered = createTerrainProvider(view, options), absolute = createTerrainProvider(view, { foundationBlendM: .8 })
    const sample = createGroundSamplerMm(view, 800)
    for (let x = 100; x < view.boundsMm.width; x += 317) for (let y = 100; y < view.boundsMm.height; y += 803) {
      const ground = sample({ x, y }) / 1000
      expect(centered.getGroundHeightAt((x - 8000) / 1000, (y - 6000) / 1000)).toBeCloseTo(ground, 10)
      expect(absolute.getGroundHeightAt(x / 1000, y / 1000)).toBeCloseTo(ground, 10)
    }
    expect(() => createGroundSamplerMm(view, -500)).toThrow(RangeError)
  })

  it('keeps manual bridge contacts unchanged when only a distant furniture group is fixed', () => {
    const floorId = 'ground'
    const source = createBlankWorld({ theme: 'outdoor', widthMm: 20000, heightMm: 16000 })
    source.relations = { enabled: false, autoPropJoin: true }
    source.terrainAreas = [
      { id: 'ground', floorId, kind: 'ground', polygonMm: rect(0, 0, 20000, 16000), visibility: 'public',
        priority: 1, elevationMm: 1000, material: 'ground-rock' },
      { id: 'water', floorId, kind: 'water', polygonMm: rect(6500, 1900, 10000, 8000), visibility: 'public',
        priority: 2, elevationMm: -1200, material: 'water-stream' },
    ]
    source.paths = [{ id: 'bridge', floorId, kind: 'bridge', material: 'bridge-timber',
      centerlineMm: [{ x: 5000, y: 4000 }, { x: 12000, y: 4000 }], widthMm: 1600, elevationMm: 0, visibility: 'public' }]
    source.props = [4000, 5650, 7300].map((x, index): PropV2 => ({ id: `counter-${index}`, name: 'Counter', floorId,
      category: 'generic', moduleKind: 'counter', visibility: 'public', layer: 'object', positionMm: { x, y: 12000 },
      elevationMm: 0, rotationDeg: 0, sizeMm: { width: 1600, height: 1100, depth: 520 } }))
    const store = new WorldStore(source)
    const read = () => filterWorldForAudience(store.getSnapshot(), 'gm')
    const control = read()
    expect(control.derivedRelations).toBeUndefined()
    expect(store.setWorldRelations({ enabled: true })).toBe(true)
    const enabled = read()
    expect(createTerrainProvider(enabled).getHeightAt(8.5, 4)).toBeCloseTo(1.52, 4)
    expect(fluidBridgeProfilesChanged(control, enabled)).toBe(true)
    expect(naturalChanges(control, enabled)).not.toEqual([])
    expect(store.bakeRelationGroup({ kind: 'prop', id: 'counter-1' })).toBe(true)
    expect(store.setWorldRelations({ enabled: false })).toBe(true)
    const fixed = read()
    expect(fixed.derivedRelations?.records.map(record => record.kind)).toEqual(['prop-joint', 'prop-joint'])
    expect(fluidBridgeProfilesChanged(control, fixed)).toBe(false)
    const snapshot = (view: typeof fixed) => {
      const terrain = createTerrainProvider(view)
      const water = createFluidProfile(view, source.terrainAreas[1])!
      return { height: terrain.getHeightAt(8.5, 4), ground: terrain.getGroundHeightAt(8.5, 4),
        surface: terrain.getSurfaceType(8.5, 4), colliders: compileColliders(view).filter(box => box.tag === 'bridge'),
        contactKey: water.sampleKey(), contact: water.sample(9970, 4000) }
    }
    const baseline = snapshot(control)
    expect(baseline).toMatchObject({ height: 0, ground: -1.2, surface: 'bridge' })
    expect(baseline.colliders.length).toBeGreaterThan(0)
    expect(snapshot(fixed)).toEqual(baseline)
  })
})
