import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore, type PointMm, type TerrainHeightfieldV2 } from '@sceneweave/core'
import {
  applyTerrainBrush, beginTerrainStroke, createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle,
  inspectTerrain, sampleHeightfieldMm, terrainColor, terrainGrid, terrainPalettes, terrainRange, type TerrainSculptConfig,
} from './index.js'
import { reliefBounds } from './natural-relief.js'

const boundsMm = { x: -5000, y: -5000, width: 22000, height: 18000 }
const p = (x: number, y = 0): PointMm => ({ x, y })
const config = { mode: 'raise', radiusMm: 4000, strengthMm: 2000 } satisfies TerrainSculptConfig
const elevation = (grid: TerrainHeightfieldV2, x: number, y = 0) => sampleHeightfieldMm(grid, x, y)

function sampled(heightAt: (x: number, y: number) => number) {
  const grid = createEmptyHeightfield(boundsMm)
  const samples = Int32Array.from({ length: grid.cols * grid.rows }, (_, i) =>
    heightAt((i % grid.cols) * 1000 + boundsMm.x, Math.floor(i / grid.cols) * 1000 + boundsMm.y))
  return { ...grid, rleMm: encodeHeightfieldRle(samples) }
}

describe('shared millimetre terrain gestures', () => {
  const heightfield = sampled((x, y) => x === y ? 3500 : ((x + y) % 1200))
  const source = { boundsMm, heightfield }

  it.each(['raise', 'lower', 'smooth', 'flatten', 'erode', 'plateau', 'basin', 'riverbed', 'ridge', 'canyon', 'cliff', 'slope'] as const)(
    '%s gives the same draft at different event rates and does not stamp twice on release', mode => {
      const brush = { ...config, mode, strengthMm: 750, radiusMm: 1850 }
      const ends = [p(6000), p(9000, 4000), p(12000, 4000)]
      const sparse = beginTerrainStroke(source, p(0), brush)
      const dense = beginTerrainStroke(source, p(0), brush)
      let last = p(0)
      for (const end of ends) {
        sparse.advance(end)
        for (let i = 1; i <= 40; i++) {
          const point = p(last.x + (end.x - last.x) * i / 40, last.y + (end.y - last.y) * i / 40)
          const preview = dense.advance(point)
          expect(dense.advance(point)).toBe(preview)
        }
        expect(dense.draft).toEqual(sparse.draft)
        last = end
      }
      expect(dense.draft).not.toEqual(heightfield)
      const preview = dense.draft
      expect(dense.advance(last, true)).toBe(preview)
      expect(dense.advance(p(1000))).toBe(preview)
      expect(sparse.base).toBe(heightfield)
      expect(elevation(heightfield, 0)).toBe(3500)
    })

  it('hits consistent hard cores, shape corners and different falloffs at the same radius', () => {
    const dot = (settings: Partial<TerrainSculptConfig>) => beginTerrainStroke({ boundsMm }, p(0), { ...config, ...settings }).draft
    expect(elevation(dot({}), 1000)).toBe(1688)
    expect(elevation(dot({ falloff: 'linear' }), 1000)).toBe(1500)
    expect(elevation(dot({ falloff: 'sharp' }), 1000)).toBe(1125)
    expect(elevation(dot({ hardness: 0.5 }), 2000)).toBe(2000)
    expect(elevation(dot({ hardness: 1 }), 4000)).toBe(0)
    expect(elevation(dot({ shape: 'square', hardness: 1 }), 3000, 3000)).toBe(2000)
    expect(elevation(dot({}), 3000, 3000)).toBe(0)
    expect(elevation(dot({}), 2000, 2000)).toBeGreaterThan(0)
    expect(elevation(dot({ shape: 'diamond' }), 2000, 2000)).toBe(0)
  })

  it('does not turn a sub-spacing jitter or an off-map gesture into a new edit', () => {
    const start = beginTerrainStroke({ boundsMm }, p(0), config)
    const tap = start.draft
    expect(start.advance(p(200), true)).toBe(tap)
    expect(elevation(start.draft, 0)).toBe(2000)
    const missed = beginTerrainStroke(source, p(-1e12, -1e12), config)
    expect(missed.advance(p(1e12, -1e12), true)).toBe(missed.base)
    const crossing = beginTerrainStroke({ boundsMm }, p(-1e12), { ...config, radiusMm: 1000 })
    expect(elevation(crossing.advance(p(1e12), true), 0)).toBeGreaterThan(0)
  })

  it('retains the previous preview and validates every untrusted copy of a draft', () => {
    const stroke = beginTerrainStroke(source, p(0), config)
    const first = stroke.draft
    const saved = structuredClone(first)
    const copy = decodeHeightfieldRle(first)
    copy.fill(123)
    stroke.advance(p(8000))
    expect(first).toEqual(saved)
    expect(decodeHeightfieldRle(first)).toEqual(decodeHeightfieldRle(saved))
    expect(inspectTerrain(first, p(3000))).toEqual(inspectTerrain(saved, p(3000)))
    expect(() => { first.rleMm[1] = 50001 }).toThrow()
    expect(() => { first.originMm.x++ }).toThrow()
    expect(() => decodeHeightfieldRle({ ...first, cols: 1000000 })).toThrow()
    saved.rleMm[1] = 50001
    expect(() => decodeHeightfieldRle(saved)).toThrow()
  })

  it('does not miss the centre of a coarse cell or affect remote vertices with a tiny brush', () => {
    const wide = { boundsMm: { x: 0, y: 0, width: 2560000, height: 40000 } }
    for (const mode of ['raise', 'lower', 'ridge', 'plateau', 'basin', 'canyon', 'riverbed', 'flatten'] as const) {
      const stroke = beginTerrainStroke(wide, p(15000, 15000), { ...config, mode, radiusMm: 500, targetElevationMm: -1000 })
      expect(elevation(stroke.draft, 15000, 15000)).not.toBe(0)
      expect(decodeHeightfieldRle(stroke.draft).filter(h => h !== 0)).toHaveLength(4)
      const line = stroke.advance(p(105000, 15000), true)
      for (let x = 15000; x <= 105000; x += 2500) {
        expect(elevation(line, x, 15000)).not.toBe(0)
        expect(elevation(line, x, 0)).toBe(0)
        expect(elevation(line, x, 30000)).toBe(0)
      }
    }
  })

  it('clips the stroke centre to the map and preserves an older field beyond the partial edge cells', () => {
    const small = { boundsMm: { x: 250, y: 250, width: 4500, height: 4500 }, heightfield }
    for (const mode of ['raise', 'lower', 'smooth', 'erode', 'ridge', 'cliff', 'slope', 'flatten'] as const) {
      const brush = { ...config, mode, targetElevationMm: 2500 }
      const miss = beginTerrainStroke(small, p(-2000, 249), brush)
      expect(miss.advance(p(8000, 249), true)).toBe(heightfield)
      const crossing = beginTerrainStroke(small, p(-2000, 2500), brush)
      const result = crossing.advance(p(8000, 2500), true)
      expect(result).not.toEqual(heightfield)
      for (const x of [-3000, -1000, 6000, 9000]) expect(elevation(result, x, 2000)).toBe(elevation(heightfield, x, 2000))
      expect(elevation(result, 2000, 6000)).toBe(elevation(heightfield, 2000, 6000))
    }
  })

  it('keeps the same hard edge when the pointer crosses the map between events', () => {
    const start = p(4000, -7000), end = p(6000, -1000)
    for (const mode of ['ridge', 'plateau', 'canyon', 'flatten'] as const) {
      const brush = { ...config, mode, radiusMm: 8000, hardness: 1, targetElevationMm: 3000 }
      const sparse = beginTerrainStroke(source, start, brush)
      const dense = beginTerrainStroke(source, start, brush)
      for (let i = 1; i <= 20; i++) dense.advance(p(start.x + 100 * i, start.y + 300 * i))
      expect(sparse.advance(end, true)).toEqual(dense.draft)
      expect(elevation(dense.draft, 14000, -1000)).toBe(elevation(heightfield, 14000, -1000))
    }
  })

  it('meets an unsnapped slope target and preserves the straight middle of the grade', () => {
    const start = p(1420, 1181), end = p(9420, 7181)
    const stroke = beginTerrainStroke({ boundsMm }, start, { ...config, mode: 'slope', radiusMm: 2500, targetElevationMm: 5000 })
    const slope = stroke.advance(end, true)
    expect(inspectTerrain(slope, start).heightMm).toBe(0)
    expect(inspectTerrain(slope, end).heightMm).toBe(5000)
    for (const t of [0.25, 0.5, 0.75]) {
      const read = inspectTerrain(slope, p(start.x + 8000 * t, start.y + 6000 * t))
      expect(read.heightMm).toBe(5000 * t)
      expect(read.slope).toBeCloseTo(26.565, 3)
    }
    const nearVertex = beginTerrainStroke({ boundsMm }, p(3002, 7004), {
      ...config, mode: 'slope', radiusMm: 2500, targetElevationMm: 3000,
    }).advance(p(9002, 7004), true)
    expect(elevation(nearVertex, 4000, 7000)).toBeCloseTo(499, 0)
  })

  it('hits an exact level between vertices for every shape without changing the result on subdivided diagonals', () => {
    for (const shape of ['circle', 'diamond', 'square'] as const) {
      const brush = { ...config, mode: 'flatten', shape, radiusMm: 2500, targetElevationMm: -1234 } as const
      const start = p(123, 456), end = p(8123, 11456)
      const stroke = beginTerrainStroke(source, start, brush)
      const result = stroke.advance(end)
      for (let i = 0; i <= 100; i++) {
        expect(elevation(result, start.x + i * 80, start.y + i * 110)).toBe(-1234)
      }
      expect(stroke.advance(start, true)).toBe(result)
      for (const radiusMm of [500, 1250]) {
        const settings = { ...brush, radiusMm }
        const fast = beginTerrainStroke(source, p(0), settings)
        const slow = beginTerrainStroke(source, p(0), settings)
        for (let i = 1; i <= 25; i++) slow.advance(p(i * 280, i * 760))
        expect(fast.advance(p(7000, 19000), true)).toEqual(slow.draft)
      }
    }
  })

  it('pulls a straight grade between the sampled ends, discarding the previous direction', () => {
    const floor = { boundsMm, heightfield: sampled((x, y) => x === 10000 ? 3000 : y === 8000 ? 6000 : -1000) }
    const slope = beginTerrainStroke(floor, p(0), { ...config, mode: 'slope', hardness: 0.5 })
    expect(slope.draft).toBe(slope.base)
    expect(elevation(slope.advance(p(0, 8000)), 0, 4000)).toBe(2500)
    const turned = slope.advance(p(10000))
    expect(elevation(turned, 0, 4000)).toBe(-1000)
    expect(elevation(turned, 5000)).toBe(1000)
    expect(elevation(turned, 5000, 2000)).toBe(1000)
    expect(elevation(turned, 5000, 3000)).toBe(0)
    expect(elevation(turned, 10000)).toBe(3000)
    expect(slope.advance(p(0), true)).toBe(slope.base)
    const forced = beginTerrainStroke(floor, p(0), { ...config, mode: 'slope', targetElevationMm: -5000 })
    const descending = forced.advance(p(10000), true)
    expect(elevation(descending, 5000)).toBe(-3000)
    expect(elevation(descending, 10000)).toBe(-5000)
  })

  it.each(['circle', 'diamond', 'square'] as const)('flattens a swept %s exactly to its target with no dabs at the join', shape => {
    const brush = { ...config, mode: 'flatten', radiusMm: 3050, targetElevationMm: -5555, strengthMm: 100, shape } as const
    const stroke = beginTerrainStroke(source, p(0), brush)
    const result = stroke.advance(p(6000, 6000))
    for (const x of [0, 1000, 3000, 6000]) expect(elevation(result, x, x)).toBe(-5555)
    expect(stroke.advance(p(0), true)).toEqual(result)
    expect(elevation(result, 2000, 6000) === elevation(heightfield, 2000, 6000)).toBe(shape === 'diamond')
  })

  it('respects the 50 m floor envelope, tiny strengths and zero-radius brushes', () => {
    const low = sampled(() => -49950)
    const valley = beginTerrainStroke({ boundsMm, heightfield: low }, p(0), { ...config, mode: 'lower' })
    expect(elevation(valley.draft, 0)).toBe(-50000)
    const high = sampled(() => 49900)
    const peak = beginTerrainStroke({ boundsMm, heightfield: high }, p(0), { ...config, mode: 'ridge' })
    expect(elevation(peak.draft, 0)).toBe(50000)
    expect(beginTerrainStroke(source, p(0), { ...config, radiusMm: 0 }).draft).toBe(heightfield)
    expect(beginTerrainStroke(source, p(0), { ...config, strengthMm: 0 }).draft).toBe(heightfield)
    for (const settings of [{ hardness: -1 }, { hardness: 1.1 }, { targetElevationMm: 50001 }, { radiusMm: -1 }, { strengthMm: NaN }]) {
      expect(() => beginTerrainStroke(source, p(0), { ...config, ...settings })).toThrow(RangeError)
    }
    expect(() => beginTerrainStroke(source, p(0), { ...config, mode: 'flatten', targetElevationMm: null! })).toThrow(RangeError)
    expect(() => applyTerrainBrush(heightfield, { ...config, centerMm: p(0), hardness: NaN })).toThrow(RangeError)
  })
})

describe('landform profiles', () => {
  it('builds a sharp ridge once per stroke and raises the left bank in the direction of travel', () => {
    const ridge = beginTerrainStroke({ boundsMm }, p(0), { ...config, mode: 'ridge' })
    const first = ridge.advance(p(12000))
    expect(elevation(first, 6000)).toBe(2000)
    expect(elevation(first, 6000, 2000)).toBe(586)
    expect(ridge.advance(p(0), true)).toEqual(first)
    const cliff = (start: number, end: number) => {
      const stroke = beginTerrainStroke({ boundsMm }, p(start), { ...config, mode: 'cliff' })
      expect(stroke.draft).toBe(stroke.base)
      return stroke.advance(p(end), true)
    }
    const forward = cliff(0, 12000), back = cliff(12000, 0)
    expect(elevation(forward, 6000, -2000)).toBe(1000)
    expect(elevation(back, 6000, -2000)).toBe(0)
    expect(elevation(forward, 6000, 2000)).toBe(0)
    expect(elevation(back, 6000, 2000)).toBe(1000)
  })

  it('cuts canyons relative to the existing profile, holds the riverbed level and retains deeper pools', () => {
    const floor = { boundsMm, heightfield: sampled(x => x === 9000 ? -4000 : x / 2) }
    const paint = (mode: 'canyon' | 'riverbed' | 'plateau' | 'basin') =>
      beginTerrainStroke(floor, p(0), { ...config, mode }).advance(p(10000), true)
    const canyon = paint('canyon'), river = paint('riverbed'), basin = paint('basin'), plateau = paint('plateau')
    expect(elevation(canyon, 6000)).toBe(1000)
    expect(elevation(river, 6000)).toBe(-2000)
    expect(elevation(plateau, 6000)).toBe(2000)
    expect(elevation(canyon, 9000)).toBe(-6000)
    expect(elevation(basin, 9000)).toBe(-4000)
    expect(elevation(river, 9000)).toBe(-4000)
    expect(elevation(canyon, 0, 2000)).toBe(-1750)
    expect(elevation(river, 0, 2000)).toBe(-1500)
    expect(elevation(basin, 0, 2000)).toBe(-1000)
  })

  it('moves soil downslope while conserving mass, respecting edges, slope threshold and transfer limits', () => {
    const spike = sampled((x, y) => x === 0 && y === 0 ? 12000 : 0)
    const erosion = { ...config, mode: 'erode', hardness: 1, centerMm: p(0), strengthMm: 500 } as const
    const result = applyTerrainBrush(spike, erosion)
    expect(elevation(result, 0)).toBe(11500)
    for (const [x, y] of [[1000, 0], [0, 1000], [-1000, 0], [0, -1000]]) expect(elevation(result, x, y)).toBe(125)
    const stable = sampled((x, y) => (x + y) / 2)
    expect(applyTerrainBrush(stable, erosion)).toBe(stable)
    const bounded = applyTerrainBrush(spike, { ...erosion, minElevationMm: 0, maxElevationMm: 40 })
    expect(elevation(bounded, 1000)).toBe(40)
    let current = spike
    for (let n = 0; n < 50; n++) current = applyTerrainBrush(current, { ...erosion, strengthMm: 50000 })
    const samples = decodeHeightfieldRle(current)
    expect(samples.reduce((a, b) => a + b, 0)).toBe(12000)
    expect(samples.every(h => h >= 0 && h <= 12000)).toBe(true)
    expect(elevation(current, 4000)).toBe(0)
    expect(elevation(current, 0)).toBeLessThan(2000)
    expect(applyTerrainBrush(current, erosion)).toBe(current)
  })

  it('transfers a small amount to adjacent vertices when the erosion brush fits inside one cell', () => {
    const peak = sampled((x, y) => x === 0 && y === 0 ? 12000 : 0)
    const stroke = beginTerrainStroke({ boundsMm, heightfield: peak }, p(0), { ...config, mode: 'erode', radiusMm: 500 })
    expect(elevation(stroke.draft, 0)).toBeLessThan(12000)
    expect(elevation(stroke.draft, 1000)).toBeGreaterThan(0)
    expect(elevation(stroke.draft, 1000, 1000)).toBe(0)
    expect(decodeHeightfieldRle(stroke.draft).reduce((total, value) => total + value, 0)).toBe(12000)
    const flat = beginTerrainStroke({ boundsMm }, p(0), { ...config, mode: 'erode', radiusMm: 500 })
    expect(flat.advance(p(3000), true)).toBe(flat.base)
  })
})

describe('terrain coverage and diagnostics', () => {
  it('keeps old vertices aligned in millimetres, adapts to larger bounds and rejects an oversized grid', () => {
    const heightfield = sampled((x, y) => x / 10 - y / 2)
    expect(terrainGrid({ boundsMm, heightfield })).toBe(heightfield)
    const larger = { x: -6250, y: -12340, width: 91010, height: 35060 }
    const extended = terrainGrid({ boundsMm: larger, heightfield })
    expect(extended.originMm).toEqual(p(-7000, -13000))
    expect(elevation(extended, -5000, 3000)).toBe(-2000)
    expect(elevation(extended, -6000, 3000)).toBe(-2000)
    const large = terrainGrid({ boundsMm: { ...larger, width: 950001 }, heightfield })
    expect(large.cols).toBe(257)
    expect(large.cellSizeMm).toBe(Math.ceil(950001 / 256))
    const max = terrainGrid({ boundsMm: { ...larger, width: 2560000 } })
    expect(max.cellSizeMm).toBe(10000)
    expect(() => terrainGrid({ boundsMm: { ...larger, width: 2560001 } })).toThrow('2560')
  })

  it('retains editability on the far side of a large floor and restores the original world on undo', () => {
    const doc = createBlankWorld({ widthMm: 480000, heightMm: 120000 })
    const store = new WorldStore(doc)
    const initial = store.getSnapshot()
    const floor = initial.floors[0]
    const stroke = beginTerrainStroke(floor, p(450000, 30000), { ...config, mode: 'plateau', hardness: 0.65, radiusMm: 12000 })
    expect(elevation(stroke.draft, 450000, 30000)).toBe(2000)
    expect(store.setFloorHeightfield(floor.id, stroke.draft)).toBe(true)
    expect(parseWorldBlueprint(JSON.stringify(store.getSnapshot())).floors[0].heightfield).toEqual(stroke.draft)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(initial)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toEqual(stroke.draft)
  })

  it('fits old maps from public geometry even if a hidden room expands the GM view', () => {
    const doc = createBlankWorld({ widthMm: 9000, heightMm: 12000 })
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    const store = new WorldStore(doc)
    const publicBounds = () => reliefBounds(filterWorldForAudience(store.getSnapshot(), 'player'))
    const before = publicBounds()
    expect(before).toMatchObject({ width: 9000, height: 12000 })
    expect(store.addRoom({ floorId: doc.floors[0].id, polygonMm: [p(18000), p(20000), p(20000, 3000), p(18000, 3000)], visibility: 'gm' })).toBeTruthy()
    expect(publicBounds()).toEqual(before)
  })

  it('keeps legacy auto-fit heightfields editable when no visible objects remain', () => {
    const doc = createBlankWorld()
    const floor = doc.floors[0]
    floor.boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    floor.heightfield = sampled(() => 1000)
    doc.terrainAreas = []
    expect(reliefBounds(filterWorldForAudience(doc, 'player'))).toEqual(boundsMm)
    const stroke = beginTerrainStroke(floor, p(15000, 11000), config)
    expect(elevation(stroke.draft, 15000, 11000)).toBe(3000)
    expect(elevation(stroke.draft, 0)).toBe(1000)
    expect(stroke.base).toBe(floor.heightfield)
  })

  it('reports bilinear heights and slope in degrees with consistent bands across both views', () => {
    const ramp = sampled(x => x)
    const { min, max } = terrainRange(ramp)
    expect({ min, max }).toEqual({ min: -5000, max: 17000 })
    expect(inspectTerrain(undefined, p(0))).toEqual({ heightMm: 0, slope: 0 })
    const { heightMm, slope } = inspectTerrain(ramp, p(-1250))
    expect(heightMm).toBe(-1250)
    expect(slope).toBeCloseTo(45)
    expect(terrainColor('slope', min, max, heightMm, slope)).toBe(terrainPalettes.slope[4])
    expect(terrainColor('elevation', min, max, 6000, slope)).toBe(terrainPalettes.elevation[2])
    expect(terrainColor('elevation', 0, 0, 0, 0)).toBe(terrainPalettes.elevation[2])
  })

  it('matches the bulk height/slope reader for runs spanning rows and clamped edge samples', () => {
    const grid = sampled((x, y) => y === 0 && x > 0 ? x : x > 4000 ? y : 0)
    const decoded = decodeHeightfieldRle(grid)
    for (const point of [p(-6000, -5400), p(-2499, 450), p(1220), p(9999, 500), p(17000, 13000), p(17500, 13110)]) {
      const value = inspectTerrain(grid, point)
      expect(value).toEqual(inspectTerrain(grid, point, decoded))
      expect(value.heightMm).toBe(Math.round(elevation(grid, point.x, point.y)))
    }
  })
})
