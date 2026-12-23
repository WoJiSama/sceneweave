import { describe, expect, it } from 'vitest'
import { filterSceneForAudience, filterWorldForAudience } from '../audience.js'
import { WorldStore } from '../commands.js'
import { createBlankWorld } from '../starter-scenes.js'
import { parseWorldBlueprint, serializeWorldBlueprint, worldRelationsConfigSchema } from '../validate.js'
import { createEscarpmentProfile, escarpmentCourses, escarpmentMeshStations, escarpmentSeed } from './escarpment.js'
import type { EscarpmentV2 } from './types.js'

const cliff: EscarpmentV2 = {
  id: 'test-cliff', floorId: 'ground', visibility: 'public', highSide: 'left',
  guideMm: [{ x: 2000, y: 8000 }, { x: 16000, y: 8000 }],
  stations: [
    { distanceMm: 0, bottomElevationMm: 0, topElevationMm: 6000, overhangMm: -3000 },
    { distanceMm: 7000, bottomElevationMm: 0, topElevationMm: 6000, overhangMm: 0 },
    { distanceMm: 14000, bottomElevationMm: 0, topElevationMm: 6000, overhangMm: 2500 },
  ],
}

describe('立体崖壁', () => {
  it('keeps seeded block widths bounded and every authored station exact', () => {
    const seed = escarpmentSeed(cliff.guideMm)
    expect(seed).toBe(879009727)
    expect(escarpmentSeed(cliff.guideMm.map(p => ({ ...p })))).toBe(seed)
    const long = { ...cliff, guideMm: [cliff.guideMm[0], { x: 98000, y: 8000 }], seed }
    const distances = escarpmentMeshStations(createEscarpmentProfile(long), long.stations)
    expect(distances).toEqual(expect.arrayContaining([0, 7000, 14000, 96000]))
    const widths = distances.slice(1).map((d, i) => d - distances[i])
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(2800)
    expect(Math.max(...widths)).toBeLessThanOrEqual(6500)
    expect(new Set(widths).size).toBeGreaterThan(5)
    for (const [from, to, lo, hi] of [[1, 5999, 2, 3], [10000, 20000, 4, 6], [30000, 45000, 7, 10]]) {
      for (let h = from; h <= to; h += 499) {
        expect(escarpmentCourses(h)).toBeGreaterThanOrEqual(lo)
        expect(escarpmentCourses(h)).toBeLessThanOrEqual(hi)
      }
    }
  })

  it('persists a coordinate-derived seed through undo, redo and a saved blueprint without backfilling old cliffs', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 22000 }))
    const seed = escarpmentSeed(cliff.guideMm)
    expect(store.addEscarpment({ ...cliff, seed })).toBe(cliff.id)
    expect(store.undo()).toBe(true)
    expect(store.redo()).toBe(true)
    const saved = store.getSnapshot()
    expect(parseWorldBlueprint(serializeWorldBlueprint(saved)).escarpments?.[0].seed).toBe(seed)
    expect(parseWorldBlueprint(serializeWorldBlueprint({ ...saved, escarpments: [cliff] })).escarpments?.[0]).not.toHaveProperty('seed')
  })

  it('smoothly crosses vertical, clamps its stations, and reverses the high side', () => {
    const profile = createEscarpmentProfile(cliff)
    expect(profile.at(7000)).toMatchObject({ pointMm: { x: 9000, y: 8000 }, outward: { x: 0, y: 1 }, overhangMm: 0 })
    expect(profile.at(-2).overhangMm).toBe(-3000)
    expect(profile.at(15000).overhangMm).toBe(2500)
    let previous = -3000
    for (let n = 25; n <= profile.lengthMm; n += 25) {
      const current = profile.at(n).overhangMm
      expect(current).toBeGreaterThanOrEqual(previous)
      expect(current).toBeLessThanOrEqual(2500)
      previous = current
    }
    expect(createEscarpmentProfile({ ...cliff, highSide: 'right' }).at(7000).outward.y).toBe(-1)
  })

  it('wraps a closed profile and its derivative at the guide origin', () => {
    const profile = createEscarpmentProfile({ ...cliff, closed: true,
      guideMm: [{ x: 0, y: 0 }, { x: 16000, y: 0 }, { x: 16000, y: 16000 }, { x: 0, y: 16000 }],
      stations: [{ ...cliff.stations[0], distanceMm: 5000 }, { ...cliff.stations[2], distanceMm: 40000 }],
    })
    expect(profile.at(100)).toEqual(profile.at(profile.lengthMm + 100))
    const a = profile.at(-.01).overhangMm, b = profile.at(0).overhangMm, c = profile.at(.01).overhangMm
    expect((b - a) / .01).toBeCloseTo((c - b) / .01, 6)
  })

  it('protects saves and filters private cliffs and inherited private occupants', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 22000 }))
    expect(store.addEscarpment({ ...cliff, visibility: 'gm' })).toBe(cliff.id)
    expect(store.getSnapshot().relations).toEqual({ enabled: false, spatialVersion: 2 })
    const v1 = worldRelationsConfigSchema.extend({ spatialVersion: worldRelationsConfigSchema.shape.spatialVersion
      .refine(version => version !== 2) })
    expect(v1.safeParse(store.getSnapshot().relations).success).toBe(false)
    const cut = store.addExcavation({ floorId: 'ground', terrainFloorId: 'ground', spaceId: cliff.id, visibility: 'public',
      bottomElevationMm: 0, clearHeightMm: 3000,
      polygonMm: [{ x: 6000, y: 5000 }, { x: 9000, y: 5000 }, { x: 9000, y: 9000 }, { x: 6000, y: 9000 }],
    })
    expect(cut).toBeTruthy()
    const saved = store.getSnapshot()
    expect(parseWorldBlueprint(serializeWorldBlueprint(saved))).toEqual(saved)
    expect(filterSceneForAudience(saved, 'player').escarpments).toEqual([])
    expect(filterSceneForAudience(saved, 'player').excavations).toEqual([])
    expect(filterWorldForAudience(saved, 'player').escarpments).toBeUndefined()
    expect(store.updateEscarpment(cliff.id, { visibility: 'public' })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').escarpments).toHaveLength(1)
    store.undo()
    expect(store.getSnapshot()).toBe(saved)
    store.redo()
    expect(filterWorldForAudience(store.getSnapshot(), 'player').excavations).toHaveLength(1)
  })

  it('rejects ambiguous overlapping host corridors and invalid stations atomically', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 24000, heightMm: 22000 }))
    expect(store.addEscarpment(cliff)).toBeTruthy()
    const saved = store.getSnapshot()
    expect(store.addEscarpment({ ...cliff, id: 'overlap' })).toBeNull()
    expect(store.updateEscarpment(cliff.id, { stations: [
      { ...cliff.stations[0], topElevationMm: 0 },
    ] })).toBe(false)
    expect(store.getSnapshot()).toBe(saved)
    expect(store.deleteEscarpment(cliff.id)).toBe(true)
    expect(store.getSnapshot().escarpments).toEqual([])
  })
})
