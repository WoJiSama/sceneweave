import type { GenerationRecipe, NaturalGenerationRecipe } from './contracts.js'
import type { SizeMm } from '../model/scene.js'

export const COASTAL_ASCENT_VERSION = 10
export const WEATHERED_COAST_VERSION = 11
export const NATURAL_STONE_COAST_VERSION = 12
export const ERODED_COAST_VERSION = 13
export const INLAND_TERRAIN_VERSION = 14
export const INLAND_TERRAIN_KINDS = ['river', 'forest', 'mixed', 'lake', 'hill'] as const
export const CANYON_DETAIL_FINISH = 'canyon-detail-v1' as const
export type CanyonDetailFinish = typeof CANYON_DETAIL_FINISH
export const COASTAL_ASCENT_VERSIONS = Object.freeze([
  COASTAL_ASCENT_VERSION, WEATHERED_COAST_VERSION, NATURAL_STONE_COAST_VERSION, ERODED_COAST_VERSION,
] as const)
export type CoastalAscentVersion = typeof COASTAL_ASCENT_VERSIONS[number]

export function isCoastalAscentVersion(version: unknown): version is CoastalAscentVersion {
  return COASTAL_ASCENT_VERSIONS.some(value => value === version)
}

/** Fresh requests use the default preset. Replay uses the recorded version. */
export function defaultTerrainAlgorithmVersion(kind: NaturalGenerationRecipe['parameters']['terrainKind']) {
  if (kind === 'island' || kind === 'coast') return ERODED_COAST_VERSION
  return kind === 'forest' || kind === 'river' ? INLAND_TERRAIN_VERSION : 5
}

export function isTerrainGenerationSize({ width, height }: SizeMm): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width >= 24000 && width <= 120000 && height >= 18000 && height <= 90000
    && width >= height && width <= height * 1.8
}

/** Local edits of managed output require the exact stored algorithm, recipe and terrain kind. */
export function supportsProfiledTerrainEdit(recipe: GenerationRecipe): boolean {
  const { algorithmId, algorithmVersion, recipeVersion, parameters } = recipe
  if (algorithmVersion !== recipeVersion) return false
  if (algorithmVersion === 4 || algorithmVersion === 5) return algorithmId === 'terrain-scene' || algorithmId === 'terrain-scene-t3'
  if (algorithmVersion === 8) return algorithmId === 'terrain-scene-t3' && parameters.terrainKind === 'forest'
  if (algorithmVersion === 9) return algorithmId === 'terrain-scene' && parameters.terrainKind === 'coast'
  if (algorithmVersion === INLAND_TERRAIN_VERSION) return algorithmId === 'terrain-scene-t3'
    && INLAND_TERRAIN_KINDS.some(kind => kind === parameters.terrainKind)
  return isCoastalAscentVersion(algorithmVersion) && algorithmId === 'terrain-scene' && (parameters.terrainKind === 'island' || parameters.terrainKind === 'coast')
}
