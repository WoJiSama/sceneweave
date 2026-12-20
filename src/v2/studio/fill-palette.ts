import type { PropCategory, PropV2 } from '@sceneweave/core'
import type { FillItem } from '@sceneweave/generators'
import { catalogProp } from './furniture.js'
import { getPropCatalogItem } from './prop-catalog.js'

interface FillPreset {
  id: string
  label: string
  pattern: 'natural' | 'clusters' | 'grid' | 'road'
  count: number
  spacingMm: number
  minScale: number
  maxScale: number
  rotation: 'random' | 'aligned' | 'jitter'
  items: readonly { category: PropCategory; weight: number }[]
}

export const FILL_PRESETS: readonly FillPreset[] = [
  {
    id: 'grove', label: '林下混生', pattern: 'natural', count: 64, spacingMm: 1200, minScale: 0.7, maxScale: 1.18, rotation: 'random',
    items: [
      { category: 'pine-tree', weight: 3 }, { category: 'broadleaf-tree', weight: 3 }, { category: 'willow-tree', weight: 1 },
      { category: 'shrub', weight: 4 }, { category: 'fern', weight: 6 }, { category: 'fallen-log', weight: 1 },
    ],
  },
  {
    id: 'meadow', label: '草甸', pattern: 'clusters', count: 96, spacingMm: 550, minScale: 0.7, maxScale: 1.26, rotation: 'random',
    items: [
      { category: 'grass-tuft', weight: 5 }, { category: 'flower-patch', weight: 4 }, { category: 'fern', weight: 1 },
    ],
  },
  {
    id: 'rockery', label: '石林', pattern: 'clusters', count: 36, spacingMm: 1250, minScale: 0.65, maxScale: 1.34, rotation: 'random',
    items: [
      { category: 'boulder', weight: 7 }, { category: 'rubble-pile', weight: 3 }, { category: 'dead-tree', weight: 1 },
    ],
  },
  {
    id: 'ruins', label: '遗迹残迹', pattern: 'clusters', count: 24, spacingMm: 1150, minScale: 0.76, maxScale: 1.18, rotation: 'jitter',
    items: [
      { category: 'rubble-pile', weight: 6 }, { category: 'column-base', weight: 3 }, { category: 'fallen-column', weight: 2 },
      { category: 'broken-statue', weight: 1 }, { category: 'grave-slab', weight: 1 },
    ],
  },
  {
    id: 'camp', label: '野营补给', pattern: 'clusters', count: 14, spacingMm: 1300, minScale: 0.88, maxScale: 1.12, rotation: 'jitter',
    items: [
      { category: 'tent', weight: 4 }, { category: 'bedroll', weight: 3 }, { category: 'crate', weight: 3 },
      { category: 'rucksack', weight: 2 }, { category: 'campfire', weight: 1 },
    ],
  },
  {
    id: 'avenue', label: '行道树', pattern: 'road', count: 32, spacingMm: 4200, minScale: 0.86, maxScale: 1.1, rotation: 'jitter',
    items: [
      { category: 'broadleaf-tree', weight: 5 }, { category: 'pine-tree', weight: 2 }, { category: 'willow-tree', weight: 1 },
    ],
  },
  {
    id: 'market', label: '沿街市集', pattern: 'road', count: 16, spacingMm: 2500, minScale: 0.96, maxScale: 1.04, rotation: 'aligned',
    items: [
      { category: 'market-stall', weight: 7 }, { category: 'crate', weight: 3 }, { category: 'grain-sack', weight: 2 },
      { category: 'barrel', weight: 1 },
    ],
  },
  {
    id: 'warehouse', label: '仓储', pattern: 'grid', count: 30, spacingMm: 1050, minScale: 0.9, maxScale: 1.08, rotation: 'aligned',
    items: [
      { category: 'crate', weight: 6 }, { category: 'barrel', weight: 4 }, { category: 'grain-sack', weight: 3 },
      { category: 'open-cask', weight: 1 },
    ],
  },
  {
    id: 'interior', label: '厅堂桌凳', pattern: 'grid', count: 18, spacingMm: 2050, minScale: 0.96, maxScale: 1.04, rotation: 'aligned',
    items: [
      { category: 'trestle-table', weight: 5 }, { category: 'wooden-bench', weight: 4 }, { category: 'stool', weight: 3 },
    ],
  },
]

export function catalogFillItem(
  category: PropCategory,
  weight?: number,
  variant?: { packAssetId?: string; modelVariant?: number; name?: string; sizeMm?: PropV2['sizeMm'] },
): FillItem {
  const item = getPropCatalogItem(category)
  if (!item) throw new RangeError(`Unknown catalog category: ${category}`)
  const { name, sizeMm, layer, rotationDeg, glow } = catalogProp(item)
  return {
    category,
    name: variant?.name ?? name,
    sizeMm: { ...(variant?.sizeMm ?? sizeMm) },
    layer,
    rotationDeg,
    ...(glow && { glow: { ...glow } }),
    ...(weight !== undefined && { weight }),
    ...(variant?.packAssetId !== undefined && { packAssetId: variant.packAssetId }),
    ...(variant?.modelVariant !== undefined && { modelVariant: variant.modelVariant }),
  }
}

/** The source supplies appearance and local geometry. The fill target supplies placement. */
export function propFillItem(prop: PropV2, weight?: number): FillItem | undefined {
  if (prop.token) return undefined
  const {
    category, name, sizeMm, layer, rotationDeg, scale, modelSeed, volumeKind, modelAssetId, textureAssetId, sideTextureAssetId,
    tint, glow, isDecoration, fluidContact, sightlineSegmentsMm, packAssetId, modelVariant,
  } = prop
  return {
    category, name, sizeMm: { ...sizeMm }, layer, rotationDeg,
    ...(prop.mirrored !== undefined && { mirrored: prop.mirrored }),
    ...(weight !== undefined && { weight }),
    ...(scale !== undefined && { scale }),
    ...(modelSeed !== undefined && { modelSeed }),
    ...(packAssetId !== undefined && { packAssetId }),
    ...(modelVariant !== undefined && { modelVariant }),
    ...(volumeKind !== undefined && { volumeKind }),
    ...(modelAssetId !== undefined && { modelAssetId }),
    ...(textureAssetId !== undefined && { textureAssetId }),
    ...(sideTextureAssetId !== undefined && { sideTextureAssetId }),
    ...(tint !== undefined && { tint }),
    ...(glow !== undefined && { glow: glow === null ? null : { ...glow } }),
    ...(isDecoration !== undefined && { isDecoration }),
    ...(fluidContact !== undefined && { fluidContact }),
    ...(sightlineSegmentsMm !== undefined && { sightlineSegmentsMm: sightlineSegmentsMm.map(([a, b]) => [{ ...a }, { ...b }]) }),
  }
}
