import { describe, expect, it } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore,
  type PathV2, type TerrainHeightfieldV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { gradeRoad, gradeTerrain } from './earthworks.js'
import { createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, sampleHeightfieldMm } from './heightfield.js'

const pt = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, right: number, bottom: number) => [pt(x, y), pt(right, y), pt(right, bottom), pt(x, bottom)]
const visible = (doc: WorldDocumentV2) => filterWorldForAudience(doc, 'player')
const route = { kind: 'road', id: 'switchback', shoulderMm: 2000 } as const
const road: PathV2 = {
  id: route.id, floorId: 'ground', kind: 'road', visibility: 'public', material: 'path-cobble',
  centerlineMm: [pt(2000, 4000), pt(8000, 4000), pt(8000, 8000)], widthMm: 2000, elevationMm: 0,
}
function world(widthMm = 12000, heightMm = 12000) {
  const doc = createBlankWorld({ widthMm, heightMm })
  doc.paths.push(road)
  return doc
}
function withRelief(doc: WorldDocumentV2, f: (x: number, y: number) => number, step = 1000) {
  const floor = doc.floors[0]
  const grid = createEmptyHeightfield(floor.boundsMm, step)
  const samples = Array.from({ length: grid.rows * grid.cols }, (_, i) =>
    f(grid.originMm.x + i % grid.cols * step, grid.originMm.y + Math.floor(i / grid.cols) * step))
  floor.heightfield = { ...grid, rleMm: encodeHeightfieldRle(samples) }
  return doc
}
const sample = (hf: TerrainHeightfieldV2 | undefined, x: number, y: number) => sampleHeightfieldMm(hf!, x, y)

describe('road cut and fill', () => {
  it('meets a grade at unsnapped endpoints of a diagonal and includes endpoint corrections in the earthwork estimate', () => {
    const doc = world()
    const a = pt(2250, 2500), b = pt(9250, 8500)
    const track = { ...road, widthMm: 1600, centerlineMm: [a, b] }
    const result = gradeRoad(visible(doc), track, { shoulderMm: 1500, fromMm: -1200, toMm: 1800 })
    expect(Math.round(sample(result.heightfield, a.x, a.y))).toBe(-1200)
    expect(Math.round(sample(result.heightfield, b.x, b.y))).toBe(1800)
    const hf = result.heightfield!
    const samples = decodeHeightfieldRle(hf)
    const net = samples.reduce((sum, h, i) => {
      const wx = i % hf.cols === 0 || i % hf.cols === hf.cols - 1 ? 0.5 : 1
      const wy = i < hf.cols || i >= samples.length - hf.cols ? 0.5 : 1
      return sum + h * wx * wy / 1000
    }, 0)
    expect(result.fillM3 - result.cutM3).toBeCloseTo(net, 6)
  })

  it('interpolates by chainage through a bend, cutting highs and filling lows without changing the source', () => {
    const doc = withRelief(world(), x => x === 8000 ? 2000 : x === 4000 ? 5000 : x === 6000 ? -2000 : 0)
    const before = structuredClone(doc)
    const { heightfield, cutM3, fillM3 } = gradeTerrain(visible(doc), route)
    expect(sample(heightfield, 2000, 4000)).toBe(0)
    expect(sample(heightfield, 4000, 4000)).toBe(400)
    expect(sample(heightfield, 6000, 4000)).toBe(800)
    expect(sample(heightfield, 8000, 4000)).toBe(1200)
    expect(sample(heightfield, 8000, 7000)).toBe(1800)
    expect(sample(heightfield, 8000, 8000)).toBe(2000)
    expect(cutM3).toBeGreaterThan(0)
    expect(fillM3).toBeGreaterThan(0)
    expect(doc).toEqual(before)
  })

  it('keeps the whole road width, blends the shoulder, and leaves the exact outer perimeter unchanged', () => {
    const view = visible(world())
    const settings = { ...route, fromMm: 1000, toMm: 1000 }
    const { heightfield } = gradeTerrain(view, settings)
    expect(sample(heightfield, 4000, 3000)).toBe(1000)
    expect(sample(heightfield, 4000, 2000)).toBe(500)
    expect(sample(heightfield, 4000, 1000)).toBe(0)
    expect(sample(heightfield, 1000, 4000)).toBe(1000)
    expect(sample(heightfield, 0, 4000)).toBe(500)
    expect(sample(gradeTerrain(view, { ...settings, shoulderMm: 0 }).heightfield, 4000, 2000)).toBe(0)
    expect(gradeTerrain(view, route)).toEqual({ cutM3: 0, fillM3: 0, heightfield: undefined })
  })

  it('samples the public threshold at a road end, even before the new road exists', () => {
    const blank = world()
    blank.paths = []
    const { doc } = addRoomWithSharedWalls(blank, { floorId: 'ground', elevationMm: 2500, polygonMm: rect(8000, 8000, 11000, 11000) })
    const draft = gradeRoad(visible(doc), road, route)
    expect(sample(draft.heightfield, 8000, 4000)).toBe(1500)
    expect(sample(draft.heightfield, 8000, 8000)).toBe(2500)
    expect(gradeTerrain(visible({ ...doc, paths: [road] }), route)).toEqual(draft)
  })

  it('covers a pending extension, preserving the existing grid and remote authored detail', () => {
    const original = withRelief(world(5000, 5000), (x, y) => x === 500 && y === 500 ? 750 : 0, 500)
    const { heightfield } = gradeRoad(visible(original), road, { shoulderMm: 0, toMm: 3000 })
    expect(heightfield).toMatchObject({ cellSizeMm: 500, originMm: pt(0, 0), cols: 17, rows: 17 })
    expect(sample(heightfield, 500, 500)).toBe(750)
    expect(sample(heightfield, 8000, 8000)).toBe(3000)
    expect(gradeRoad(visible(world(600000, 7000)), { ...road, centerlineMm: [pt(0, 0), pt(600000, 0)] },
      { shoulderMm: 0, toMm: 3000 }).heightfield?.cols).toBe(257)
  })

  it('covers the road width on an auto-sized floor without inheriting distant mask boundaries', () => {
    const doc = world()
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.terrainAreas = []
    doc.paths = [{ ...road, centerlineMm: [pt(0, 0), pt(6000, 0)] }]
    const options = { ...route, fromMm: 1000, toMm: 2000 }
    const result = gradeTerrain(visible(doc), options)
    expect(sample(result.heightfield, 3000, 0)).toBe(1500)
    expect(sample(result.heightfield, 3000, -1000)).toBe(1500)
    expect(sample(result.heightfield, 3000, 2000)).toBe(750)
    doc.privacyMasks.push({ id: 'mask', floorId: 'ground', polygonMm: rect(14000, 0, 15000, 1000), preservePublicRooms: true })
    expect(gradeTerrain(visible(doc), options)).toEqual(result)
  })
})

describe('floor-relative pads, water and earthwork volumes', () => {
  it('flattens a foundation to the room datum, smooths the apron and round-trips in one edit', () => {
    const blank = world()
    blank.floors[0].elevationMm = blank.terrainAreas[0].elevationMm = 5000
    const { doc, roomId } = addRoomWithSharedWalls(blank, { floorId: 'ground', elevationMm: 4000, polygonMm: rect(3000, 3000, 7000, 7000) })
    const store = new WorldStore(doc)
    const before = store.getSnapshot()
    const result = gradeTerrain(visible(before), { kind: 'room', id: roomId, shoulderMm: 2000 })
    expect(sample(result.heightfield, 5000, 5000)).toBe(-1000)
    expect(sample(result.heightfield, 3000, 3000)).toBe(-1000)
    expect(sample(result.heightfield, 2000, 5000)).toBe(-500)
    expect(sample(result.heightfield, 1000, 5000)).toBe(0)
    expect(store.setFloorHeightfield('ground', result.heightfield)).toBe(true)
    const after = store.getSnapshot()
    expect(parseWorldBlueprint(JSON.stringify(after))).toEqual(after)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toEqual(after)
  })

  it('honors a concave street block and preserves the notch', () => {
    const doc = world()
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'block', priority: 1, polygonMm: [
      pt(1000, 1000), pt(6000, 1000), pt(6000, 3000), pt(3000, 3000), pt(3000, 6000), pt(1000, 6000),
    ] })
    const { heightfield } = gradeTerrain(visible(doc), { kind: 'ground', id: 'block', shoulderMm: 0, fromMm: 1100 })
    expect(sample(heightfield, 2000, 5000)).toBe(1100)
    expect(sample(heightfield, 5000, 2000)).toBe(1100)
    expect(sample(heightfield, 5000, 5000)).toBe(0)
  })

  it('keeps both sides of the apron on an auto-sized floor with a larger underlying grid', () => {
    const doc = withRelief(world(), () => 0)
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.terrainAreas[0].polygonMm = rect(3000, 3000, 7000, 7000)
    const settings = { kind: 'ground', id: 'base-ground', shoulderMm: 2000, fromMm: 1000 } as const
    const result = gradeTerrain(visible(doc), settings)
    expect(sample(result.heightfield, 2000, 5000)).toBe(500)
    expect(sample(result.heightfield, 8000, 5000)).toBe(500)
    expect(sample(result.heightfield, 5000, 8000)).toBe(500)
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 12000, height: 12000 }
    expect(gradeTerrain(visible(doc), settings)).toEqual(result)
  })

  it('cuts a riverbed below its explicit water surface without raising a pre-existing depression', () => {
    const doc = withRelief(world(), x => x === 4000 ? -3500 : 200)
    doc.floors[0].elevationMm = 5000
    doc.terrainAreas.push({
      ...doc.terrainAreas[0], kind: 'water', id: 'lake', elevationMm: 5000, polygonMm: rect(3000, 3000, 7000, 7000),
      fluid: { mode: 'still', bank: 'auto', liquid: 'water', surfaceElevationMm: 5200, depthMm: 1200 },
    })
    const { heightfield, cutM3, fillM3 } = gradeTerrain(visible(doc), { kind: 'water', id: 'lake', shoulderMm: 2000 })
    expect(sample(heightfield, 4000, 4000)).toBe(-3500)
    expect(sample(heightfield, 5000, 5000)).toBe(-1000)
    expect(sample(heightfield, 5000, 2000)).toBe(-400)
    expect(cutM3).toBeGreaterThan(0)
    expect(fillM3).toBe(0)
  })

  it('clips volume to a partial last cell with a shifted origin and does not taper off at the boundary', () => {
    const doc = world(2500, 1600)
    doc.floors[0].boundsMm = { x: -9000, y: 3250, width: 2500, height: 1600 }
    doc.terrainAreas[0].polygonMm = rect(-9000, 3250, -6500, 4850)
    const settings = { kind: 'ground', id: 'base-ground', shoulderMm: 0, fromMm: 1000 } as const
    const result = gradeTerrain(visible(doc), settings)
    expect(result.cutM3).toBe(0)
    expect(result.fillM3).toBeCloseTo(4, 8)
    expect(sample(result.heightfield, -6500, 4850)).toBe(1000)
    doc.floors[0].heightfield = result.heightfield
    const cut = gradeTerrain(visible(doc), { ...settings, fromMm: -500 })
    expect(cut.cutM3).toBeCloseTo(6, 8)
    expect(cut.fillM3).toBe(0)
    expect(decodeHeightfieldRle(cut.heightfield!).every(h => h === -500)).toBe(true)
  })
})

describe('public terrain editing guards', () => {
  it('excludes private pads, paths and waters, even if they overlap the road endpoint', () => {
    const blank = withRelief(world(), x => x / 2)
    const { doc, roomId } = addRoomWithSharedWalls(blank, {
      floorId: 'ground', elevationMm: 9500, polygonMm: rect(8000, 8000, 11000, 11000), visibility: 'gm',
    })
    doc.paths = [...doc.paths, { ...road, visibility: 'gm', id: 'private' }]
    doc.terrainAreas = [...doc.terrainAreas, { ...doc.terrainAreas[0], id: 'pool', visibility: 'gm', kind: 'water', elevationMm: -7500 }]
    const view = visible(doc)
    expect(gradeTerrain(view, route)).toEqual(gradeTerrain(visible(blank), route))
    expect(() => gradeTerrain(view, { ...route, kind: 'room', id: roomId })).toThrow()
    expect(() => gradeTerrain(view, { ...route, id: 'private' })).toThrow()
    expect(() => gradeTerrain(view, { ...route, kind: 'water', id: 'pool' })).toThrow()
    expect(() => gradeTerrain(filterWorldForAudience(doc, 'gm'), route)).toThrow()
    expect(() => gradeRoad(view, { ...road, visibility: 'gm' }, route)).toThrow()
    expect(() => gradeRoad(view, { ...road, floorId: 'different' }, route)).toThrow()
  })

  it('rejects invalid grades and non-road geometry before touching the floor', () => {
    const view = visible(world())
    for (const patch of [{ shoulderMm: -1 }, { fromMm: 0.5 }, { toMm: Infinity }, { fromMm: -50001 }]) {
      expect(() => gradeTerrain(view, { ...route, ...patch })).toThrow(RangeError)
    }
    expect(() => gradeRoad(view, { ...road, centerlineMm: [pt(0, 0), pt(0, 0)] }, route)).toThrow(RangeError)
    expect(() => gradeRoad(view, { ...road, kind: 'bridge' }, route)).toThrow(RangeError)
    expect(() => gradeRoad(view, { ...road, widthMm: -1000 }, route)).toThrow(RangeError)
    expect(view.floor.heightfield).toBeUndefined()
  })
})
