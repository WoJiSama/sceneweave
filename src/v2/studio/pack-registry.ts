import type { FlagshipMapStyleId, MapStylePreset, WeatheringLevel } from '@sceneweave/core'
import type { GeneratorPackId } from '@sceneweave/generators'
import type { ThreeThemePack } from '@sceneweave/render-three'

export type { FlagshipMapStyleId, MapStylePreset }

export const STUDIO_PACK_LABELS = {
  'fantasy-medieval': '中世纪',
  'fairytale-riverside': '童话',
  'modern-urban': '现代',
  'cyberpunk-industrial': '工业赛博朋克',
  'cthulhu-investigation': '克苏鲁调查',
  'ocean-archipelago': '远洋海岛',
} as const satisfies Record<GeneratorPackId, string>

export const CREATION_THEME_LABELS = {
  'fantasy-medieval': STUDIO_PACK_LABELS['fantasy-medieval'],
  'fairytale-riverside': STUDIO_PACK_LABELS['fairytale-riverside'],
} as const

export type CreationThemeId = keyof typeof CREATION_THEME_LABELS
export const DEFAULT_CREATION_THEME: CreationThemeId = 'fantasy-medieval'

export function isCreationThemeId(packId: string): packId is CreationThemeId {
  return Object.hasOwn(CREATION_THEME_LABELS, packId)
}

export function studioPackLabel(packId: string): string {
  return isKnownStudioPackId(packId) ? STUDIO_PACK_LABELS[packId] : packId
}

export function creationThemeChoices(current?: string): Readonly<Record<string, string>> {
  return current && !isCreationThemeId(current)
    ? { ...CREATION_THEME_LABELS, [current]: studioPackLabel(current) }
    : CREATION_THEME_LABELS
}

export const WEATHERING_LABELS: Record<WeatheringLevel, string> = {
  clean: '整洁', 'lived-in': '日常', weathered: '陈旧', ruined: '破败',
}

export const WEATHERING_LEVELS: readonly WeatheringLevel[] = ['clean', 'lived-in', 'weathered', 'ruined']

export function isKnownStudioPackId(packId: string): packId is keyof typeof STUDIO_PACK_LABELS {
  return Object.prototype.hasOwnProperty.call(STUDIO_PACK_LABELS, packId)
}

export async function loadThemePacks(packIds: readonly string[], existing?: ReadonlyMap<string, ThreeThemePack>): Promise<{
  packs: Map<string, ThreeThemePack>; missing: string[]
}> {
  const packs = new Map<string, ThreeThemePack>()
  const missing: string[] = []
  // Independent module requests can overlap. Commit in author order even
  // when imports settle out of order or one theme is unavailable.
  const ids = [...new Set(packIds)]
  const loaded = await Promise.all(ids.map(id => isKnownStudioPackId(id)
    ? existing?.get(id) ?? loadThreeThemePack(id).catch(() => undefined) : undefined))
  for (const [index, id] of ids.entries()) {
    const pack = loaded[index]
    if (pack) packs.set(id, pack)
    else missing.push(id)
  }
  return { packs, missing }
}

async function loadThreeThemeFactory(packId: string) {
  switch (packId) {
    case 'fantasy-medieval': return (await import('@sceneweave/pack-fantasy-medieval')).createFantasyMedievalPack
    case 'fairytale-riverside': return (await import('@sceneweave/pack-fairytale-riverside')).createFairytaleRiversidePack
    case 'cyberpunk-industrial': return (await import('@sceneweave/pack-cyberpunk-industrial')).createCyberpunkIndustrialPack
    case 'cthulhu-investigation': return (await import('@sceneweave/pack-cthulhu-investigation')).createCthulhuInvestigationPack
    case 'modern-urban': return (await import('@sceneweave/pack-modern-urban')).createModernUrbanPack
    case 'ocean-archipelago': return (await import('@sceneweave/pack-ocean-archipelago')).createOceanArchipelagoPack
    default: throw new RangeError(`主题包不可用：${packId}`)
  }
}

export async function prefetchThreeThemePack(packId: string): Promise<void> {
  await loadThreeThemeFactory(packId)
}

export async function loadThreeThemePack(packId: string): Promise<ThreeThemePack> {
  const create = await loadThreeThemeFactory(packId)
  return create()
}
