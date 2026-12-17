import type { WeatheringLevel } from '@sceneweave/core'
import type { GeneratorPackId } from '@sceneweave/generators'
import type { ThreeThemePack } from '@sceneweave/render-three'

export const STUDIO_PACK_LABELS = {
  'fantasy-medieval': '奇幻中世纪',
  'cyberpunk-industrial': '工业赛博朋克',
  'cthulhu-investigation': '克苏鲁调查',
  'modern-urban': '现代都市',
  'ocean-archipelago': '远洋海岛',
} as const satisfies Record<GeneratorPackId, string>

export const WEATHERING_LABELS: Record<WeatheringLevel, string> = {
  clean: '整洁', 'lived-in': '日常', weathered: '陈旧', ruined: '破败',
}

export const WEATHERING_LEVELS: readonly WeatheringLevel[] = ['clean', 'lived-in', 'weathered', 'ruined']

export function isKnownStudioPackId(packId: string): boolean {
  return Object.prototype.hasOwnProperty.call(STUDIO_PACK_LABELS, packId)
}

export async function loadThemePacks(packIds: readonly string[], existing?: ReadonlyMap<string, ThreeThemePack>): Promise<{
  packs: Map<string, ThreeThemePack>; missing: string[]
}> {
  const packs = new Map<string, ThreeThemePack>()
  const missing: string[] = []
  for (const packId of new Set(packIds)) {
    if (!isKnownStudioPackId(packId)) {
      missing.push(packId)
      continue
    }
    const cached = existing?.get(packId)
    if (cached) {
      packs.set(packId, cached)
      continue
    }
    try {
      packs.set(packId, await loadThreeThemePack(packId))
    } catch {
      missing.push(packId)
    }
  }
  return { packs, missing }
}

export async function loadThreeThemePack(packId: string): Promise<ThreeThemePack> {
  switch (packId) {
    case 'cyberpunk-industrial': return (await import('@sceneweave/pack-cyberpunk-industrial')).createCyberpunkIndustrialPack()
    case 'cthulhu-investigation': return (await import('@sceneweave/pack-cthulhu-investigation')).createCthulhuInvestigationPack()
    case 'modern-urban': return (await import('@sceneweave/pack-modern-urban')).createModernUrbanPack()
    case 'ocean-archipelago': return (await import('@sceneweave/pack-ocean-archipelago')).createOceanArchipelagoPack()
    default: return (await import('@sceneweave/pack-fantasy-medieval')).createFantasyMedievalPack()
  }
}
