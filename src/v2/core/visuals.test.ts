import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import { resolveVisuals } from './visuals.js'

describe('independent 3D visual modules', () => {
  it('resolves the same snapshot for either edit order and retains overrides through the player filter', () => {
    const doc = createBlankWorld()
    const steps = [
      (s: WorldStore) => s.setVisualModule('focus', { distance: 85 }),
      (s: WorldStore) => s.setVisualModule('color', { saturation: 112, warmth: -22 }),
      (s: WorldStore) => s.setVisualModule('light', { sun: 155, azimuth: 72 }),
      (s: WorldStore) => s.setVisualModule('surface', { wet: 48, roughness: 70 }),
      (s: WorldStore) => s.setVisualModule('air', { mist: 36, shafts: 50 }),
      (s: WorldStore) => s.setVisualModule('wind', { strength: 114, sway: 63 }),
      (s: WorldStore) => s.setVisualModule('motion', { water: 83, props: 108 }),
      (s: WorldStore) => s.setEnvironment({ timeOfDay: 'night', weather: 'rain' }),
      (s: WorldStore) => s.setVisualModule('focus', { blur: 71 }),
    ]
    const a = new WorldStore(doc), b = new WorldStore(doc)
    const floors = a.getSnapshot().floors
    steps.forEach(step => step(a))
    steps.toReversed().forEach(step => step(b))
    const after = a.getSnapshot()
    expect(b.getSnapshot().environment).toEqual(after.environment)
    expect(resolveVisuals(after.environment)).toEqual(resolveVisuals(b.getSnapshot().environment))
    expect(resolveVisuals(after.environment)).toMatchObject({
      focus: { blur: 71, distance: 85 }, color: { warmth: -22 }, light: { sun: 155 }, air: { mist: 36 },
      surface: { wet: 48, roughness: 70 }, wind: { strength: 114, sway: 63 }, motion: { water: 83, props: 108 },
    })
    expect(filterWorldForAudience(parseWorldBlueprint(JSON.parse(JSON.stringify(after))), 'player').environment).toEqual(after.environment)
    expect(after.floors).toBe(floors)
  })

  it('bypasses, restores, resets and undoes one module without losing settings of other modules', () => {
    const s = new WorldStore(createBlankWorld())
    s.setVisualModule('color', { exposure: 122 })
    s.setVisualModule('wind', { strength: 0, angle: 36 })
    const before = s.getSnapshot()
    expect(s.setVisualModule('wind', { strength: 0 })).toBe(false)
    expect(s.setVisualModule('wind', { enabled: false })).toBe(true)
    const muted = s.getSnapshot().environment
    expect(resolveVisuals(muted)).toMatchObject({ wind: { strength: 100, angle: 0 }, color: { exposure: 122 } })
    expect(resolveVisuals(muted, true).wind).toMatchObject({ strength: 0, angle: 36 })
    expect(s.undo()).toBe(true)
    expect(s.getSnapshot()).toBe(before)
    expect(s.redo()).toBe(true)
    s.setVisualModule('wind', { enabled: true })
    expect(resolveVisuals(s.getSnapshot().environment)).toEqual(resolveVisuals(before.environment))
    s.setVisualModule('wind', null)
    expect(s.getSnapshot().environment.visuals3D).toEqual({ color: { exposure: 122 } })
    s.setVisualModule('color', null)
    expect(s.getSnapshot().environment).not.toHaveProperty('visuals3D')
  })

  it('preserves the weather default when editing only sunlight and accepts an explicit zero mist', () => {
    const s = new WorldStore(createBlankWorld())
    s.setVisualModule('air', { shafts: 82 })
    s.setEnvironment({ weather: 'fog' })
    expect(resolveVisuals(s.getSnapshot().environment).air.mist).toBe(100)
    s.setVisualModule('air', { mist: 0 })
    s.setEnvironment({ weather: 'clear' })
    s.setEnvironment({ weather: 'fog' })
    expect(resolveVisuals(s.getSnapshot().environment).air).toMatchObject({ shafts: 82, mist: 0 })
    s.setVisualModule('air', null)
    expect(resolveVisuals(s.getSnapshot().environment).air.mist).toBe(100)
  })

  it.each([{ focus: { blur: 101 } }, { color: { exposure: NaN } }, { motion: { water: -1 } },
    { light: { azimuth: 1.5 } }, { wind: { privateNote: 'x' } }, { unknown: {} }])('rejects invalid visual data %j', visuals3D => {
    const doc = createBlankWorld()
    expect(() => parseWorldBlueprint({ ...doc, environment: { ...doc.environment, visuals3D } })).toThrow()
  })
})
