import {
  addRoomWithSharedWalls, createBlankWorld, createNaturalSurface, filterWorldForAudience, parseWorldBlueprint, WorldStore,
  type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { createEmptyHeightfield, createFluidField, hasNonZeroHeightfield } from '@sceneweave/terrain'
import { describe, expect, it } from 'vitest'
import { generateProceduralWorld, supportsWildernessTerrain, withWildernessTerrain } from './index.js'

function river(floorId: string, elevationMm: number): TerrainAreaV2 {
  return {
    id: `creek-${floorId}`, floorId, elevationMm, kind: 'water', material: 'water-stream', priority: 1, visibility: 'public',
    polygonMm: [{ x: 13000, y: 0 }, { x: 15500, y: 0 }, { x: 15500, y: 18000 }, { x: 13000, y: 18000 }],
    fluid: {
      liquid: 'water', mode: 'river', bank: 'auto', speedMmPerSec: 780, widthMm: 2500, seed: 1543,
      centerlineMm: [{ x: 14250, y: 0 }, { x: 14250, y: 18000 }],
    },
  }
}

describe('applying wilderness terrain to older maps', () => {
  it('edits the chosen floor atomically and preserves both visible water levels and flow settings', () => {
    const blank = createBlankWorld({ theme: 'outdoor' })
    const [ground] = blank.floors
    const [base] = blank.terrainAreas
    const upper = { ...ground, id: 'ridge', index: 1, elevationMm: 3000 }
    const lowerWater = river(ground.id, -350)
    const upperWater = river(upper.id, 2650)
    const before: WorldDocumentV2 = {
      ...blank, floors: [ground, upper],
      terrainAreas: [base, lowerWater, { ...base, id: 'base-ridge', floorId: upper.id, elevationMm: upper.elevationMm }, upperWater],
    }
    const waterBefore = createFluidField(filterWorldForAudience(before, 'player', upper.id)).profile(upperWater)!
    const options = { floorId: upper.id, seed: 1543 }
    expect(supportsWildernessTerrain(before, upper.id)).toBe(true)
    expect(supportsWildernessTerrain(before, 'missing')).toBe(false)
    const next = withWildernessTerrain(before, options)
    expect(next.floors[0]).toBe(ground)
    expect(next.terrainAreas[1]).toBe(lowerWater)
    expect(next.floors[1].nature).toMatchObject({ enabled: true, seed: 1543 })
    expect(hasNonZeroHeightfield(next.floors[1].heightfield)).toBe(true)
    expect(next.terrainAreas[3].fluid).toEqual({ ...upperWater.fluid, surfaceElevationMm: waterBefore.surfaceElevationMm })
    const waterAfter = createFluidField(filterWorldForAudience(next, 'player', upper.id)).profile(next.terrainAreas[3])!
    expect(waterAfter.surfaceElevationMm).toBe(waterBefore.surfaceElevationMm)
    expect(waterAfter.hasReliableFlow).toBe(true)
    expect(withWildernessTerrain(next, options)).toBe(next)
    expect(withWildernessTerrain(before, { floorId: 'missing' })).toBe(before)
    expect(parseWorldBlueprint(JSON.stringify(next))).toEqual(next)

    const store = new WorldStore(before)
    const original = store.getSnapshot()
    expect(store.replaceDocument(next)).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(original)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toEqual(next)
  })

  it('retains authored relief, terrain settings, weather override and extensions', () => {
    const blank = createBlankWorld({ theme: 'outdoor' })
    const [floor] = blank.floors
    const nature = { ...createNaturalSurface('rock', 'summer'), enabled: false, seed: 105 }
    const heightfield = createEmptyHeightfield(floor.boundsMm)
    const water = river(floor.id, -350)
    water.fluid!.surfaceElevationMm = -120
    const before: WorldDocumentV2 = {
      ...blank, environment: { ...blank.environment, stageMode: 'plinth' },
      floors: [{ ...floor, heightfield, nature }], terrainAreas: [...blank.terrainAreas, water],
      extensions: { 'custom-weather': { revised: true } },
    }
    const next = withWildernessTerrain(before, { weather: 'rain', seed: 42 })
    expect(next.environment).toEqual({ ...before.environment, weather: 'rain' })
    expect(next.floors).toBe(before.floors)
    expect(next.terrainAreas).toBe(before.terrainAreas)
    expect(next.extensions).toBe(before.extensions)
  })

  it('builds the same public relief when a hidden room and a hidden water area are present', () => {
    const blank = createBlankWorld({ theme: 'outdoor' })
    const [floor] = blank.floors
    const publicMap = { ...blank, terrainAreas: [...blank.terrainAreas, river(floor.id, -350)] }
    const { doc: privateMap } = addRoomWithSharedWalls(publicMap, {
      name: '主持人草棚', floorId: floor.id, visibility: 'gm',
      polygonMm: [{ x: 2000, y: 8000 }, { x: 4000, y: 8000 }, { x: 4000, y: 10000 }, { x: 2000, y: 10000 }],
    })
    privateMap.terrainAreas.push({
      ...river(floor.id, -740), id: 'hidden-pool', visibility: 'gm', fluid: undefined,
      polygonMm: [{ x: 6500, y: 8000 }, { x: 8500, y: 8000 }, { x: 8500, y: 10000 }, { x: 6500, y: 10000 }],
    })
    const options = { seed: 1543 }
    expect(filterWorldForAudience(withWildernessTerrain(privateMap, options), 'player'))
      .toEqual(filterWorldForAudience(withWildernessTerrain(publicMap, options), 'player'))
  })

  it.each([
    { archetype: 'street', packId: 'fantasy-medieval' },
    { archetype: 'wilderness', packId: 'cyberpunk-industrial' },
    { archetype: 'wilderness', packId: 'modern-urban' },
  ] as const)('preserves the hard surfaces of $packId $archetype', options => {
    const before = generateProceduralWorld({ ...options, size: 'small' })
    expect(supportsWildernessTerrain(before)).toBe(false)
    expect(withWildernessTerrain(before)).toBe(before)
  })

  it('keeps an interior floor with a hand-drawn water feature on its authored materials', () => {
    const before = createBlankWorld({ theme: 'indoor' })
    const water = river(before.floors[0].id, -350)
    before.terrainAreas.push(water)
    expect(supportsWildernessTerrain(before)).toBe(false)
    expect(withWildernessTerrain(before)).toBe(before)
  })
})
