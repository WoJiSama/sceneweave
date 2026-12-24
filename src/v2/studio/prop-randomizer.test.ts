import { describe, expect, it } from 'vitest'
import { FILL_VARIANT_SEEDS } from '@sceneweave/generators'
import {
  advancePropPlacementStep, computePropPlacementSample, DEFAULT_PROP_RANDOM_CONFIG, listPropVariantPresets,
  rerollPropPlacementSeed, type PropPlacementRandomConfig,
} from './prop-randomizer.js'

const randomConfig: Readonly<PropPlacementRandomConfig> = Object.freeze({
  ...DEFAULT_PROP_RANDOM_CONFIG, randomizeRotation: true, randomizeScale: true, seed: 42, step: 8,
})

describe('prop placement sampling', () => {
  it('produces identical preview and commit values for each placement, with 15-degree rotations', () => {
    let config = randomConfig
    const rotations = new Set<number>()
    for (let index = 0; index < 32; index++) {
      const preview = computePropPlacementSample(123.5, config)
      const commit = computePropPlacementSample(123.5, { ...config })
      expect(commit).toStrictEqual(preview)
      expect(preview.rotationDeg).toBeGreaterThanOrEqual(0)
      expect(preview.rotationDeg).toBeLessThan(360)
      expect(preview.rotationDeg % 15).toBe(0)
      expect(preview.scale).toBeGreaterThanOrEqual(config.minScale)
      expect(preview.scale).toBeLessThanOrEqual(config.maxScale)
      expect(Number.isInteger(preview.modelSeed)).toBe(true)
      expect(preview.modelSeed).toBeGreaterThanOrEqual(0)
      expect(preview.modelSeed).toBeLessThanOrEqual(0xffffffff)
      rotations.add(preview.rotationDeg)
      config = advancePropPlacementStep(config)
    }
    expect(rotations.size).toBeGreaterThan(1)
  })

  it('passes the original angle and unit scale through when randomness is off', () => {
    const baseAngle = -421.375
    const sample = computePropPlacementSample(baseAngle, DEFAULT_PROP_RANDOM_CONFIG)
    expect(sample.rotationDeg).toBe(baseAngle)
    expect(sample.scale).toBe(1)
    expect(sample).not.toHaveProperty('modelVariant')

    const randomized = computePropPlacementSample(baseAngle, randomConfig)
    expect(computePropPlacementSample(baseAngle, { ...randomConfig, randomizeRotation: false })).toEqual({
      ...randomized, rotationDeg: baseAngle,
    })
    expect(computePropPlacementSample(baseAngle, { ...randomConfig, randomizeScale: false })).toEqual({
      ...randomized, scale: 1,
    })
  })

  it('keeps rounded scales inside the configured bounds and supports equal endpoints', () => {
    const config = { ...randomConfig, minScale: 0.964, maxScale: 1.026 }
    for (let step = 0; step < 64; step++) {
      const { scale } = computePropPlacementSample(0, { ...config, step })
      expect(scale).toBeGreaterThanOrEqual(config.minScale)
      expect(scale).toBeLessThanOrEqual(config.maxScale)
      expect(scale).toBe(Number(scale.toFixed(2)))
    }
    expect(computePropPlacementSample(0, { ...config, minScale: 1.15, maxScale: 1.15 }).scale).toBe(1.15)
  })

  it('normalizes reversed, nonpositive, non-finite and sub-cent scale intervals', () => {
    const sampleScale = (minScale: number, maxScale: number) =>
      computePropPlacementSample(0, { ...randomConfig, minScale, maxScale }).scale
    expect(sampleScale(1.3, 0.8)).toBe(sampleScale(0.8, 1.3))
    expect(sampleScale(-2, -0.5)).toBe(0.01)
    expect(sampleScale(0, 0.02)).toBeGreaterThanOrEqual(0.01)
    expect(sampleScale(Number.NaN, Number.POSITIVE_INFINITY)).toBe(sampleScale(
      DEFAULT_PROP_RANDOM_CONFIG.minScale, DEFAULT_PROP_RANDOM_CONFIG.maxScale,
    ))
    expect(sampleScale(1.002, 1.004)).toBe(1)
  })

  it('advances only the step and produces a repeatable next sample', () => {
    const next = advancePropPlacementStep(randomConfig)
    expect(next).toStrictEqual({ ...randomConfig, step: 9 })
    expect(randomConfig.step).toBe(8)
    const previous = computePropPlacementSample(0, randomConfig)
    const sample = computePropPlacementSample(0, next)
    expect(sample.modelSeed).not.toBe(previous.modelSeed)
    expect(sample).toStrictEqual(computePropPlacementSample(0, advancePropPlacementStep(randomConfig)))
  })

  it('rerolls reproducibly and resets the preview sequence', () => {
    const rerolled = rerollPropPlacementSeed(randomConfig)
    expect(rerolled).toStrictEqual({ ...randomConfig, seed: 43, step: 0 })
    expect(computePropPlacementSample(0, rerolled)).toStrictEqual(computePropPlacementSample(0,
      rerollPropPlacementSeed({ ...randomConfig, step: 12 })))
    expect(computePropPlacementSample(0, rerolled)).not.toStrictEqual(computePropPlacementSample(0,
      { ...randomConfig, step: 0 }))
    expect(rerollPropPlacementSeed({ ...randomConfig, seed: 0xffffffff }).seed).toBe(0)
  })

  it('offers six shared seed slots and preserves a selected model variant across placements', () => {
    const slots = listPropVariantPresets('crate', 'fantasy-medieval')
    expect(slots).toHaveLength(6)
    expect(slots.map(slot => slot.modelSeed)).toEqual(FILL_VARIANT_SEEDS.slice(0, 6))
    expect(slots.map(slot => slot.variantIndex)).toEqual([0, 1, 2, 3, 4, 5])
    expect(listPropVariantPresets('fallen-log', 'modern-urban')).toEqual(slots)

    for (const { variantIndex, modelSeed } of slots) {
      const config = { ...randomConfig, variantIndex }
      expect(computePropPlacementSample(0, config)).toMatchObject({ modelVariant: variantIndex, modelSeed })
      expect(computePropPlacementSample(0, advancePropPlacementStep(config))).toMatchObject({ modelVariant: variantIndex, modelSeed })
    }
    expect(computePropPlacementSample(0, { ...randomConfig, variantIndex: 6 })).toStrictEqual(
      computePropPlacementSample(0, randomConfig))
  })
})
