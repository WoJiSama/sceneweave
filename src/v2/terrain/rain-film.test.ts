import { describe, expect, it } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterWorldForAudience } from '@sceneweave/core'
import { rainField, rainFieldSteps, remainingFilm, sameRainField } from './rain-film.js'
import { createEmptyHeightfield } from './heightfield.js'

describe('rain and drying', () => {
  it('matches the full exposure after slicing and keeps elevation changes for drying', () => {
    const world = createBlankWorld({ widthMm: 22000, heightMm: 22000 })
    const before = filterWorldForAudience(world, 'gm')
    const grid = createEmptyHeightfield(before.boundsMm)
    const after = { ...before, floor: { ...before.floor, heightfield: { ...grid, rleMm: [grid.cols * grid.rows, 1600] } } }
    expect(sameRainField(before, after, true)).toBe(true)
    expect(sameRainField(before, after)).toBe(false)
    expect(sameRainField(before, filterWorldForAudience(world, 'player'), true)).toBe(false)
    const sun = { x: 0, y: 1, z: 0 }
    const steps = rainFieldSteps(after)
    expect(steps.next().done).toBe(false)
    let result = steps.next()
    while (!result.done) result = steps.next()
    const beforeField = rainField(before)
    const wet = result.value.update(0, sun)
    expect(Buffer.from(wet).equals(beforeField.update(0, sun))).toBe(true)
    const dried = Buffer.from(result.value.update(42, sun))
    expect(dried.equals(beforeField.update(42, sun))).toBe(false)
    expect(dried.equals(rainField(after).update(42, sun))).toBe(true)
  })

  it('shares only complete matching rain grids across renderers and keeps their pixel buffers independent', () => {
    const doc = createBlankWorld({ widthMm: 7430, heightMm: 8710 })
    const view = filterWorldForAudience(doc, 'gm')
    const sun = { x: 0, y: 1, z: 0 }
    const first = rainField(view)
    const plan = first.update(0, sun)
    const bytes = plan.slice()
    const coarse = rainField(view, 200)
    expect(coarse.width).toBeLessThan(first.width)
    const hit = rainFieldSteps(structuredClone(view)).next()
    if (!hit.done) throw new Error('The 3D viewport missed the completed full-resolution field')
    expect(hit.value.update(0, sun)).toEqual(bytes)
    hit.value.update(80, sun).fill(0)
    expect(plan).toEqual(bytes)
    expect(first.update(0, sun)).toEqual(bytes)
    expect(rainFieldSteps({ ...view, audience: 'player' }).next().done).toBe(false)
    expect(rainFieldSteps({ ...view, sourceId: 'other' }).next().done).toBe(false)
    expect(rainFieldSteps({ ...view, floor: { ...view.floor, id: 'upper' } }).next().done).toBe(false)
    const mutable = structuredClone(view)
    mutable.boundsMm.width += 100
    expect(rainFieldSteps(mutable).next().done).toBe(false)
    expect(rainFieldSteps(mutable).next().done).toBe(false)
    expect(rainFieldSteps(view).next().done).toBe(true)
  })

  it('retains rain longer in basins and on shadowed slopes and is independent of playback', () => {
    expect(remainingFilm(0, 0.8, 1)).toBe(1)
    expect(remainingFilm(100, 2, 0)).toBe(0)
    expect(remainingFilm(44, 1.4, 0.6)).toBeGreaterThan(remainingFilm(44, 0.6, 0.6))
    expect(remainingFilm(44, 1, 0)).toBeGreaterThan(remainingFilm(44, 1, 1))
  })
  it('protects painted dryness and locks and distinguishes stone from timber', () => {
    const doc = createBlankWorld({ widthMm: 9000, heightMm: 9000 })
    const nature = doc.floors[0].nature = createNaturalSurface()
    const y = 3000
    for (const x of [3000, 4500]) {
      const brush = { strength: 1, pointsMm: [{ x, y }], radiusMm: 800 }
      nature.strokes.push(x === 3000 ? { ...brush, kind: 'wetness', value: 0 } : { ...brush, kind: 'lock' })
    }
    const field = () => rainField(filterWorldForAudience(doc, 'player'))
    const sample = (x: number) => {
      const f = field(), pixels = f.update(0, { x: 0, y: 1, z: 0 })
      const i = 4 * (Math.floor(y / 9000 * f.height) * f.width + Math.floor(x / 9000 * f.width))
      return [...pixels.slice(i, i + 2)]
    }
    expect(sample(3000)).toEqual([0, 0])
    expect(sample(4500)).toEqual([0, 0])
    doc.terrainAreas[0].material = 'stone-floor'
    const stone = sample(1500)
    doc.terrainAreas[0].material = 'wood-floor'
    const wood = sample(1500)
    expect(stone[1]).toBeGreaterThan(wood[1])
    expect(stone[0]).toBeLessThan(wood[0])
  })

  it('follows a natural ground change and restores the underlying finish on erase without painting over water or decking', () => {
    const doc = createBlankWorld({ widthMm: 9000, heightMm: 9000 })
    const nature = doc.floors[0].nature = createNaturalSurface('mud')
    const point = { x: 4500, y: 4500 }
    const brush = { pointsMm: [point], radiusMm: 1100, strength: 1 }
    const sample = () => {
      const f = rainField(filterWorldForAudience(doc, 'player'))
      const i = (Math.floor(f.height / 2) * f.width + Math.floor(f.width / 2)) * 4
      return [...f.update(0, { x: 0, y: 1, z: 0 }).slice(i, i + 2)]
    }
    const mud = sample()
    nature.strokes.push({ ...brush, kind: 'biome', biome: 'rock', strength: 0.5 })
    const mix = sample()
    nature.strokes.push({ ...brush, kind: 'biome', biome: 'rock' })
    const rock = sample()
    expect(mix[0]).toBeGreaterThan(rock[0])
    expect(mix[1]).toBeGreaterThan(mud[1])
    expect(mix[1]).toBeLessThan(rock[1])
    nature.strokes.push({ ...brush, kind: 'erase' })
    expect(sample()).toEqual(mud)
    nature.biome = 'rock'
    expect(sample()).toEqual(rock)
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'pond', kind: 'water', material: 'water-stream', priority: 1 })
    nature.strokes.push({ ...brush, kind: 'biome', biome: 'mud' })
    expect(sample()).toEqual([0, 0])
    doc.paths.push({ id: 'crossing', floorId: 'ground', centerlineMm: [{ x: 900, y: 4500 }, { x: 8100, y: 4500 }],
      kind: 'bridge', material: 'bridge-timber', elevationMm: 0, widthMm: 1400, visibility: 'public' })
    const timber = sample()
    expect(timber[1]).toBeGreaterThan(0)
    expect(timber).not.toEqual(mud)
    nature.strokes.length = 0
    expect(sample()).toEqual(timber)
  })
})
