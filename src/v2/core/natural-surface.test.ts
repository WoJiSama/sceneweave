import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, createNaturalSurface, filterWorldForAudience, MAX_NATURAL_STROKE_POINTS, MAX_NATURAL_STROKES,
  NATURAL_BIOMES, NATURAL_SEASONS, parseWorldBlueprint, serializeWorldBlueprint, setNaturalSurfacePreset, WorldStore,
  type NaturalSurfaceStrokeV2,
} from './index.js'

const mark = {
  kind: 'biome', biome: 'sand', pointsMm: [{ x: 1000, y: -500 }, { x: 2000, y: 1200 }], radiusMm: 750, strength: 0.8,
} satisfies NaturalSurfaceStrokeV2

describe('floor natural surface', () => {
  it('preserves optional legacy floors and makes settings, disable and remove undoable and serializable', () => {
    const world = createBlankWorld()
    const floorId = world.floors[0].id
    const store = new WorldStore(parseWorldBlueprint(serializeWorldBlueprint(world)))
    const second = store.addFloor({ name: 'Upper Floor' })!
    expect(store.getSnapshot().floors[0]).not.toHaveProperty('nature')
    const surface = { ...createNaturalSurface('sand', 'winter'), strokes: [mark] }
    expect(store.setFloorNature(floorId, surface)).toBe(true)
    expect(store.setFloorNature(floorId, surface)).toBe(false)
    expect(store.setFloorNature('missing', surface)).toBe(false)
    expect(store.getSnapshot().floors.find(floor => floor.id === second)).not.toHaveProperty('nature')
    const disabled = { ...surface, enabled: false }
    expect(store.setFloorNature(floorId, disabled)).toBe(true)
    expect(parseWorldBlueprint(serializeWorldBlueprint(store.getSnapshot())).floors[0].nature).toEqual(disabled)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().floors[0].nature).toEqual(surface)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().floors[0].nature).toEqual(disabled)
    expect(store.setFloorNature(floorId, undefined)).toBe(true)
    expect(store.getSnapshot().floors[0]).not.toHaveProperty('nature')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().floors[0].nature).toEqual(disabled)
  })

  it('protects document and store ownership of nested settings', () => {
    const doc = createBlankWorld()
    const surface = createNaturalSurface()
    surface.strokes.push({ ...mark, pointsMm: mark.pointsMm.map(point => ({ ...point })) })
    doc.floors[0].nature = surface
    const store = new WorldStore(doc)
    for (const audience of ['gm', 'player'] as const) {
      const projected = filterWorldForAudience(doc, audience).floor.nature!
      projected.grass.density = 0
      projected.strokes[0].pointsMm[0].x = 7
      expect(surface.grass.density).toBeGreaterThan(0)
      expect(surface.strokes[0].pointsMm[0].x).toBe(1000)
    }
    surface.strokes[0].pointsMm[0].x = 20
    expect(store.getSnapshot().floors[0].nature?.strokes[0].pointsMm[0].x).toBe(1000)
  })

  it('keeps custom grass parameters and local paint when changing presets', () => {
    const prior = createNaturalSurface('meadow', 'spring')
    const surface = { ...prior, seed: 989, wear: 0.42, strokes: [mark], grass: { ...prior.grass, heightMm: 510, tipColor: '#112233' } }
    const expectedDefaults = createNaturalSurface('rock', 'blight')
    expect(setNaturalSurfacePreset(surface, surface.biome, surface.season)).toBe(surface)
    expect(setNaturalSurfacePreset(surface, 'rock', 'blight')).toEqual({ ...expectedDefaults, seed: 989, wear: 0.42, strokes: [mark],
      grass: { ...expectedDefaults.grass, heightMm: 510, tipColor: '#112233' } })
    const store = new WorldStore(createBlankWorld())
    for (const biome of NATURAL_BIOMES) for (const season of NATURAL_SEASONS) {
      const preset = createNaturalSurface(biome, season)
      expect(store.setFloorNature('ground', preset)).toBe(true)
    }
  })

  it('rejects nonfinite, unsafe and over-limit settings atomically', () => {
    const doc = createBlankWorld()
    const store = new WorldStore(doc)
    const initial = store.getSnapshot()
    const surface = createNaturalSurface()
    const cases = [
      { ...surface, seed: 0.5 },
      { ...surface, grass: { ...surface.grass, rootColor: 'url(secret)' } },
      { ...surface, grass: { ...surface.grass, recoverySec: Infinity } },
      { ...surface, strokes: [{ ...mark, pointsMm: [{ x: 0.25, y: 0 }] }] },
      { ...surface, strokes: [{ ...mark, radiusMm: 100001 }] },
      { ...surface, strokes: [{ ...mark, pointsMm: Array.from({ length: MAX_NATURAL_STROKE_POINTS + 1 }, (_, x) => ({ x, y: 0 })) }] },
      { ...surface, strokes: Array.from({ length: MAX_NATURAL_STROKES + 1 }, () => mark) },
      { ...surface, strokes: [{ ...mark, pointsMm: [JSON.parse('{"x":0,"y":0,"__proto__":{}}')] }] },
    ]
    for (const candidate of cases) expect(store.setFloorNature('ground', candidate)).toBe(false)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.undo()).toBe(false)
  })
})
