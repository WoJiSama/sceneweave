import { getPackPropLabel } from '@sceneweave/core'
import type { AssetPlace, UnifiedAssetEntry, UnifiedAssetFilter } from './asset-catalog-types.js'
import { getPropCatalogItem, PROP_GROUP_LABELS, PROP_MODULE_PRESETS } from './prop-catalog.js'
import type { PropCatalogItem } from './studio-types.js'

const BOTH_PLACES = ['indoor', 'outdoor'] as const
const OUTDOOR_PROPS = new Set(['market-stall', 'handcart', 'campfire', 'street-lamp'])
const SHARED_PROPS = new Set([
  'wooden-bench', 'barrel', 'open-cask', 'crate', 'cauldron', 'anvil', 'forge', 'hay-bale', 'generic',
  'boulder', 'fern', 'flower-patch', 'bedroll', 'rucksack', 'map-roll', 'lantern', 'brazier',
  'broken-statue', 'stone-altar', 'burial-urn', 'ceremony-basin', 'column-base', 'fallen-column', 'stone-bench', 'rubble-pile',
])
const FURNITURE_PROPS = new Set(['trestle-table', 'watch-table', 'wooden-bench', 'stool', 'counter-kitchen', 'bed', 'tool-rack', 'stone-bench'])
const TREE_PROPS = new Set(['pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree'])

export function propCatalogPlaces(item: PropCatalogItem): readonly AssetPlace[] {
  if (item.moduleKind) {
    if (['counter', 'bookcase', 'shelf', 'table'].includes(item.moduleKind)) return ['indoor']
    return item.moduleKind === 'fence' ? ['outdoor'] : BOTH_PLACES
  }
  if (SHARED_PROPS.has(item.category)) return BOTH_PLACES
  if (OUTDOOR_PROPS.has(item.category) || item.group === 'nature' || item.group === 'camp') return ['outdoor']
  return item.category === 'grave-slab' ? ['outdoor'] : ['indoor']
}

export function propCatalogTags(item: PropCatalogItem): string[] {
  const tags = [PROP_GROUP_LABELS[item.group], ...item.keywords]
  if (FURNITURE_PROPS.has(item.category) || (item.moduleKind && ['counter', 'bookcase', 'shelf', 'table'].includes(item.moduleKind))) tags.push('家具')
  if (item.moduleKind === 'table' || item.category === 'trestle-table' || item.category === 'watch-table') tags.push('桌子')
  if (TREE_PROPS.has(item.category)) tags.push('树木')
  if (item.group === 'nature') tags.push('植被')
  if (item.group === 'lights') tags.push('光源')
  return tags
}

export function surfaceCatalogPlaces(targets: readonly string[]): readonly AssetPlace[] {
  const indoor = targets.includes('floor') || targets.includes('wall')
  const outdoor = targets.some(target => target === 'terrain' || target === 'path' || target === 'roof')
  return indoor && outdoor ? BOTH_PLACES : indoor ? ['indoor'] : ['outdoor']
}

export function taggedAssetPlaces(tags: readonly string[]): AssetPlace[] {
  const values = new Set<AssetPlace>()
  for (const tag of tags) {
    const normalized = tag.normalize('NFKC').trim().toLowerCase()
    if (normalized === '室内' || normalized === 'indoor') values.add('indoor')
    if (normalized === '室外' || normalized === 'outdoor') values.add('outdoor')
    if (normalized === '室内外' || normalized === '通用') {
      values.add('indoor')
      values.add('outdoor')
    }
  }
  return [...values]
}

export function matchesAssetRole(entry: UnifiedAssetEntry, role: UnifiedAssetFilter['role']): boolean {
  if (!role || role === 'all') return true
  if (role === 'opening') return entry.roles.includes('door') || entry.roles.includes('window')
  if (role === 'building') return Boolean(entry.buildingId)
  if (role === 'set') return entry.furnitureSetIndex !== undefined
  return entry.roles.includes(role)
}

export function assetPlaceLabel(place: AssetPlace): string {
  return place === 'indoor' ? '室内' : '室外'
}

export function propItemForEntry(entry: UnifiedAssetEntry, packId?: string): PropCatalogItem | undefined {
  return entry.moduleKind ? PROP_MODULE_PRESETS.find(item => item.moduleKind === entry.moduleKind)
    : entry.propCategory ? getPropCatalogItem(entry.propCategory, entry.packId ?? packId) : undefined
}

export function propFacetEntry(item: PropCatalogItem, packId?: string): UnifiedAssetEntry {
  const buildKey = item.moduleKind ? `module:${item.moduleKind}` : `prop:${item.category}`
  return {
    id: `procedural:${buildKey}`,
    name: packId && !item.moduleKind ? getPackPropLabel(packId, item.category) : item.label,
    packId,
    source: 'procedural',
    sourceLabel: '程序化',
    roles: ['prop'],
    places: propCatalogPlaces(item),
    tags: [...new Set(propCatalogTags(item))],
    propCategory: item.category,
    moduleKind: item.moduleKind,
    sizeMm: { ...item.defaultSizeMm },
    layer: item.layer,
  }
}
