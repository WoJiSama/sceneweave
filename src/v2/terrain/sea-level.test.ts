import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, isSimplePolygonMm, MAX_FLUID_POLYGON_POINTS, parseWorldBlueprint,
  pointInPolygonMm, polygonAreaMm2, WorldStore, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { createFluidField, createTerrainProvider, encodeHeightfieldRle, floodLowlands } from './index.js'

function field(cols: number, rows: number, height: (col: number, row: number) => number) {
  const doc = createBlankWorld({ widthMm: (cols - 1) * 1000, heightMm: (rows - 1) * 1000 })
  const samples = Array.from({ length: rows * cols }, (_, i) => height(i % cols, Math.floor(i / cols)))
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, rows, cols, cellSizeMm: 1000, rleMm: encodeHeightfieldRle(samples) }
  return doc
}

const flood = (doc: WorldDocumentV2, level = 0) => floodLowlands(filterWorldForAudience(doc, 'player'), level, 800, 600)
type Water = ReturnType<typeof flood>
const covered = (areas: Water, x: number, y: number) => areas.some(a => pointInPolygonMm({ x, y }, a.polygonMm))
const area = (areas: Water) => areas.reduce((sum, a) => sum + polygonAreaMm2(a.polygonMm), 0)
const rectangle = (x: number, y: number, right: number, bottom: number) =>
  [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]

describe('sea level and lowland fill', () => {
  it('clips to a partial cell at an offset floor and stores the physical bed and absolute water level', () => {
    const doc = field(4, 4, x => 300 * x - 400)
    const floor = doc.floors[0]
    floor.boundsMm = { x: -3000, y: 1200, width: 2600, height: 2350 }
    floor.heightfield!.originMm = { x: -3000, y: 1200 }
    floor.elevationMm = 3000
    doc.terrainAreas[0].polygonMm = rectangle(-3000, 1200, -400, 3550)
    doc.terrainAreas[0].elevationMm = 3000
    const water = flood(doc, -200)
    expect(water).toHaveLength(1)
    expect(water[0]).toMatchObject({ floorId: floor.id, elevationMm: 2000, visibility: 'public',
      fluid: { bankWidthMm: 600, depthMm: 800, surfaceElevationMm: 2800, mode: 'still', liquid: 'water' } })
    expect(area(water)).toBe(667 * 2350)
    expect(water[0].polygonMm).toEqual(expect.arrayContaining(rectangle(-3000, 1200, -2333, 3550)))
    const store = new WorldStore(doc)
    expect(store.addWaterAreas(water)).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(createTerrainProvider(view).getGroundHeightAt(-2.9, 1.5)).toBe(2)
    expect(createFluidField(view).profile(view.terrainAreas[1])?.surfaceElevationMm).toBe(2800)
    expect(flood(store.getSnapshot(), -200)).toEqual([])
  })

  it('joins only the submerged diagonal at a bilinear saddle, in either orientation', () => {
    for (const flip of [false, true]) {
      const diagonal = (wet: number) => field(2, 2, (x, y) => (x === y) === flip ? wet : 1000)
      const split = flood(diagonal(-500))
      expect(split).toHaveLength(2)
      expect(covered(split, 500, 500)).toBe(false)
      expect(area(split)).toBe(333 ** 2)
      const connected = flood(diagonal(-2000))
      expect(connected).toHaveLength(1)
      expect(covered(connected, 500, 500)).toBe(true)
      expect(area(connected)).toBe(1e6 - 333 ** 2)
    }
  })

  it('leaves islands dry, joins equal water surfaces and undoes a complete split shoreline as one command', () => {
    const doc = field(6, 5, (x, y) => y === 2 && (x === 1 || x === 4) ? 1000 : -1000)
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    const water = flood(before)
    expect(water.length).toBeGreaterThan(1)
    expect(area(water)).toBe(19e6)
    expect(covered(water, 1000, 2000)).toBe(false)
    expect(covered(water, 4000, 2000)).toBe(false)
    expect(covered(water, 2500, 2000)).toBe(true)
    expect(store.addWaterAreas(water)).toBe(true)
    const after = store.getSnapshot()
    expect(after.floors).toEqual(before.floors)
    const view = filterWorldForAudience(after, 'player')
    const fluid = createFluidField(view)
    expect(fluid.areas.some(a => fluid.profile(a)?.boundaries.some(b => b.kind === 'seam'))).toBe(true)
    expect(parseWorldBlueprint(JSON.stringify(after))).toEqual(after)
    expect(flood(after)).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toEqual(after)
    expect(store.updateTerrainArea(after.terrainAreas[1].id, { elevationMm: -1000 })).toBe(true)
  })

  it('preserves an existing river, pond and their settings without tracing a private pool', () => {
    const doc = createBlankWorld({ widthMm: 6000, heightMm: 4000 })
    const river: TerrainAreaV2 = { id: 'river', floorId: 'ground', kind: 'water', material: 'water-stream',
      polygonMm: rectangle(2200, 0, 3200, 4000), elevationMm: -320, priority: 1, visibility: 'public',
      fluid: { mode: 'river', liquid: 'water', bank: 'soil', surfaceElevationMm: 50,
        centerlineMm: [{ x: 2700, y: 0 }, { x: 2700, y: 4000 }], speedMmPerSec: 480 } }
    const pond: TerrainAreaV2 = { ...river, id: 'pond', polygonMm: rectangle(4000, 1000, 5000, 2000),
      fluid: { mode: 'still', liquid: 'water', bank: 'rock' } }
    doc.terrainAreas.push(river, pond)
    const baseline = flood(doc, 100)
    expect(area(baseline)).toBe(19e6)
    expect(covered(baseline, 2700, 500)).toBe(false)
    expect(covered(baseline, 4500, 1600)).toBe(false)
    const hidden: TerrainAreaV2 = { ...pond, id: 'private', visibility: 'gm', polygonMm: rectangle(500, 500, 1300, 1700) }
    doc.terrainAreas.push(hidden)
    const store = new WorldStore(doc)
    expect(flood(store.getSnapshot(), 100)).toEqual(baseline)
    expect(store.addWaterAreas(baseline)).toBe(true)
    expect(store.getSnapshot().terrainAreas.slice(1, 4)).toEqual([river, pond, hidden])
    const publicView = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(publicView.terrainAreas.some(a => a.id === hidden.id)).toBe(false)
    expect(floodLowlands(publicView, 100, 800, 600)).toEqual([])
  })

  it('skips sub-millimetre and sub-brush slivers while retaining nearby water', () => {
    const doc = field(10, 3, (x, y) => {
      if (y !== 1) return 50000
      return x === 1 ? -1 : x === 4 ? -1000 : x === 8 ? -50000 : 50000
    })
    const results = flood(doc)
    expect(results).toHaveLength(1)
    expect(area(results)).toBe(500000)
    expect(flood(createBlankWorld())).toEqual([])
    expect(flood(field(3, 3, (x, y) => x === 1 && y === 1 ? -100 : 0))).toHaveLength(1)
  })

  it('sizes automatic floors by their public heightfield without using mask extents', () => {
    const doc = field(6, 4, () => -200)
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.terrainAreas = []
    const before = flood(doc)
    expect(area(before)).toBe(15e6)
    doc.privacyMasks.push({ id: 'private', floorId: 'ground', preservePublicRooms: false,
      polygonMm: rectangle(-5000, -4000, -2000, -1300) })
    expect(flood(doc)).toEqual(before)
  })

  it('keeps a long coastline within the water polygon schema and rejects excessive fragmentation before committing', () => {
    const ribbon = field(257, 3, (x, y) => y === 1 ? -1000 : x % 2 ? 500 : 2000)
    const parts = flood(ribbon)
    expect(parts.length).toBeGreaterThan(1)
    for (const p of parts) {
      expect(p.polygonMm.length).toBeLessThanOrEqual(MAX_FLUID_POLYGON_POINTS)
      expect(isSimplePolygonMm(p.polygonMm)).toBe(true)
    }
    const store = new WorldStore(ribbon)
    expect(store.addWaterAreas(parts)).toBe(true)
    expect(flood(store.getSnapshot())).toEqual([])
    expect(() => flood(field(35, 35, (x, y) => x % 2 && y % 2 ? -1000 : 1000))).toThrow('碎片过多')
    expect(() => flood(field(257, 257, (x, y) => (x + y) % 2 ? 1 : -1))).toThrow('岸线过于复杂')
  })

  it('requires a public view, enforces bounds and rejects invalid water batches atomically', () => {
    const doc = createBlankWorld({ widthMm: 5000, heightMm: 3000 })
    const view = filterWorldForAudience(doc, 'player')
    expect(() => floodLowlands(filterWorldForAudience(doc, 'gm'), 100, 100, 0)).toThrow('玩家')
    expect(() => floodLowlands(view, 1.5, 100, 0)).toThrow()
    expect(() => floodLowlands(view, 50001, 100, 0)).toThrow()
    expect(() => floodLowlands(view, 100, 0, 0)).toThrow()
    expect(() => floodLowlands(view, 100, 100, 6001)).toThrow()
    const store = new WorldStore(doc)
    const [water] = flood(doc, 100)
    expect(store.addWaterAreas([])).toBe(false)
    expect(store.addWaterAreas([water, { ...water, polygonMm: [] }])).toBe(false)
    expect(store.addWaterAreas([water, { ...water, floorId: 'missing' }])).toBe(false)
    expect(store.canUndo()).toBe(false)
    expect(store.getSnapshot().terrainAreas).toHaveLength(1)
  })
})
