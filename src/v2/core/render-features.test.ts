import { describe, expect, it } from 'vitest'
import { createExportRenderFeatures, diffRenderOverrides, parseRenderProfile, RENDER_PRESETS, resolveRenderFeatures } from './render-features.js'

describe('render features', () => {
  it('resolves the fixed presets and never enables composition in the default balanced profile', () => {
    expect(RENDER_PRESETS.clay).toMatchObject({ clay: true, shadows: 'low', worldMedium: 'off' })
    expect(RENDER_PRESETS.draft).toMatchObject({
      clay: false, motion: 'off', shadows: 'off', localLights: 'off', waterOptics: 'flat', worldMedium: 'simple',
      detail: { resolutionCap: 1, rockDetail: 'basic', treeOverview: 'aggressive' },
    })
    expect(RENDER_PRESETS.balanced).toMatchObject({
      motion: 'reduced', shadows: 'low', localLights: 'low', waterOptics: 'flat', worldMedium: 'simple',
      detail: { resolutionCap: 1, roofTiles: 'reduced', surfaceShader: true },
    })
    expect(Object.values(RENDER_PRESETS.balanced.postFx)).toEqual([false, false, false, false, false])
    expect(Object.values(RENDER_PRESETS.high.postFx)).toEqual([true, true, true, true, true])
  })

  it('deep merges and produces only the differences, preserving explicit off values', () => {
    const overrides = { shadows: 'off', postFx: { dof: false }, detail: { grass: 'off', surfaceShader: false } } as const
    const features = resolveRenderFeatures({ preset: 'high', overrides })
    expect(features).toMatchObject({
      shadows: 'off', postFx: { ao: true, dof: false }, detail: { grass: 'off', surfaceShader: false, roofTiles: 'full' },
    })
    expect(diffRenderOverrides('high', features)).toEqual(overrides)
    expect(diffRenderOverrides('high', RENDER_PRESETS.high)).toEqual({})
    expect(Object.isFrozen(features)).toBe(true)
    expect(Object.isFrozen(features.detail)).toBe(true)
    expect(Object.isFrozen(features.postFx)).toBe(true)
    expect(RENDER_PRESETS.high.detail.grass).toBe('full')
    expect(resolveRenderFeatures({ preset: 'high', overrides: { shadows: undefined, detail: { grass: undefined } } }).detail.grass).toBe('full')
  })

  it('rejects unknown or invalid keys and resolves only the effective clay settings', () => {
    for (const value of [
      [], null, { preset: '__proto__' }, { preset: 'auto' }, { preset: 'high', adaptiveFallback: 1 },
      { preset: 'high', overrides: { clay: true } }, { preset: 'high', overrides: { automaticPropModels: false } },
      { preset: 'high', overrides: { detail: { resolutionCap: 4 } } },
      { preset: 'high', overrides: { postFx: { ao: 'true' } } }, { preset: 'high', overrides: { detail: [] } },
      JSON.parse('{"preset":"high","overrides":{"__proto__":{"clay":true}}}'),
      { get preset() { throw new Error('Accessor must not run') } },
    ]) expect(parseRenderProfile(value)).toBeUndefined()
    expect(parseRenderProfile({ preset: 'draft' })).toEqual({ preset: 'draft', adaptiveFallback: false })
    for (const resolutionCap of [0.75, 1.5] as const) {
      const overrides = { waterOptics: 'refraction', detail: { treeOverview: 'off', resolutionCap } } as const
      const parsed = parseRenderProfile({ preset: 'draft', overrides })
      expect(parsed).toBeDefined()
      expect(resolveRenderFeatures(parsed!)).toMatchObject(overrides)
    }
    const features = resolveRenderFeatures({
      preset: 'clay', overrides: { motion: 'full', shadows: 'off', postFx: { ao: true }, detail: { resolutionCap: 2, grass: 'full' } },
    })
    expect(features).toMatchObject({ clay: true, motion: 'off', shadows: 'off', postFx: { ao: false }, detail: { resolutionCap: 2, grass: 'off' } })
    expect(diffRenderOverrides('clay', features)).toEqual({ shadows: 'off', detail: { resolutionCap: 2 } })
  })

  it('keeps automatic prop models independent of rock detail and out of persistent overrides', () => {
    const high = resolveRenderFeatures({ preset: 'high', overrides: { detail: { rockDetail: 'basic' } } })
    const draft = resolveRenderFeatures({ preset: 'draft', overrides: { detail: { rockDetail: 'full' } } })
    expect(high.automaticPropModels).toBe(true)
    expect(draft.automaticPropModels).toBe(false)
    expect(diffRenderOverrides('draft', high)).not.toHaveProperty('automaticPropModels')
  })

  it('exposes an independent full-detail static export preset', () => {
    expect(createExportRenderFeatures()).toEqual({ ...RENDER_PRESETS.high, motion: 'off' })
  })
})
