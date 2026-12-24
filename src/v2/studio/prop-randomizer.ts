import type { PropCategory } from '@sceneweave/core'
import { FILL_VARIANT_SEEDS } from '@sceneweave/generators'
import { getPropCatalogItem } from './prop-catalog.js'

export interface PropPlacementRandomConfig {
  randomizeRotation: boolean
  randomizeScale: boolean
  minScale: number
  maxScale: number
  seed: number
  step: number
  variantIndex?: number
}

export const DEFAULT_PROP_RANDOM_CONFIG: Readonly<PropPlacementRandomConfig> = {
  randomizeRotation: false,
  randomizeScale: false,
  minScale: 0.9,
  maxScale: 1.1,
  seed: 1,
  step: 0,
}

const variantSeeds = FILL_VARIANT_SEEDS.slice(0, 6)
const uint32Range = 0x100000000
const minPositiveScale = 0.01
const roundScale = (scale: number) => Number(scale.toFixed(2))

function sampleScale(config: PropPlacementRandomConfig, fraction: number) {
  const lower = Number.isFinite(config.minScale) ? config.minScale : DEFAULT_PROP_RANDOM_CONFIG.minScale
  const upper = Number.isFinite(config.maxScale) ? config.maxScale : DEFAULT_PROP_RANDOM_CONFIG.maxScale
  const min = Math.max(minPositiveScale, Math.min(lower, upper))
  const max = Math.max(min, lower, upper)

  const roundedMin = roundScale(min)
  const roundedMax = roundScale(max)
  const first = roundedMin < min ? roundScale(roundedMin + 0.01) : roundedMin
  const last = roundedMax > max ? roundScale(roundedMax - 0.01) : roundedMax
  // An interval without any two-decimal scale collapses to its rounded midpoint.
  if (first > last) return roundScale(min + (max - min) / 2)
  return roundScale(first + (last - first) * fraction)
}

export function computePropPlacementSample(baseAngleDeg: number, config: PropPlacementRandomConfig) {
  let state = ((config.seed >>> 0) + Math.imul(config.step, 0x9e3779b9)) >>> 0
  // Mulberry32, returning unsigned integers suitable for PropV2.modelSeed.
  function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return (bits ^ (bits >>> 14)) >>> 0
  }

  const rotationDeg = Math.floor(next() / uint32Range * 24) * 15
  const scaleFraction = next() / uint32Range
  const modelSeed = next()
  const modelVariant = config.variantIndex
  const presetSeed = modelVariant === undefined ? undefined : variantSeeds[modelVariant]
  return {
    rotationDeg: config.randomizeRotation ? rotationDeg : baseAngleDeg,
    scale: config.randomizeScale ? sampleScale(config, scaleFraction) : 1,
    modelSeed: presetSeed ?? modelSeed,
    ...(presetSeed !== undefined && { modelVariant }),
  }
}

export function advancePropPlacementStep(config: PropPlacementRandomConfig): PropPlacementRandomConfig {
  return { ...config, step: config.step + 1 }
}

export function rerollPropPlacementSeed(config: PropPlacementRandomConfig): PropPlacementRandomConfig {
  return { ...config, seed: (config.seed + 1) >>> 0, step: 0 }
}

export function listPropVariantPresets(category: PropCategory, packId?: string) {
  if (!getPropCatalogItem(category, packId)) return []
  return variantSeeds.map((modelSeed, variantIndex) => ({ variantIndex, modelSeed }))
}
