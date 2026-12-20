import { Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { filterUnifiedAssets } from './asset-catalog.js'
import { assetPlaceLabel } from './asset-catalog-facets.js'
import { describeHouse, houseCatalogEntry } from './asset-catalog-houses.js'
import type { AssetPlace, UnifiedAssetEntry, UnifiedAssetFilter } from './asset-catalog-types.js'
import { houseId, houseKeysFromAssetCatalogIds } from './catalog-preferences.js'
import './asset-library-ui.css'

const CATEGORIES = [
  ['all', '全部类别'], ['prop', '物件'], ['set', '组合'], ['building', '建筑'],
  ['opening', '门窗'], ['architecture', '建筑构件'], ['surface', '材质'], ['token', '棋子'],
] as const
const SOURCES = [['all', '全部来源'], ['cc0-pack', 'CC0'], ['builtin', '内置'], ['personal', '个人素材']] as const
const PLACES = ['indoor', 'outdoor'] as const
const MODES = [['all', '全部'], ['favorites', '收藏'], ['recent', '最近']] as const
type CatalogMode = typeof MODES[number][0]
type Facets = Pick<UnifiedAssetFilter, 'query' | 'role' | 'source' | 'place' | 'tags'>

function previewPriority(entry: UnifiedAssetEntry) {
  if (entry.source === 'procedural') return 0
  return entry.bakeModelUrl && !entry.thumbnailUrl ? 2 : 1
}

export function useAssetLibraryFilters(
  entries: readonly UnifiedAssetEntry[],
  favoriteIds?: ReadonlySet<string>,
  recentIds?: readonly string[],
  defaultRole: UnifiedAssetFilter['role'] = 'all',
) {
  const [filter, setFilter] = useState<Facets>({ role: defaultRole })
  const [mode, setMode] = useState<CatalogMode>('all')

  // Keep the first screen drawable in 2D. Model-only cards request their own projection when scrolled into view.
  const ordered = useMemo(() => [...entries].sort((a, b) => previewPriority(a) - previewPriority(b)), [entries])
  const availableEntries = useMemo(() => {
    const known = new Set(entries.flatMap(entry => entry.buildingId ? [entry.buildingId] : []))
    if (!known.size) return ordered
    const query = houseId((filter.query ?? '').normalize('NFKC').trim().replace(/^#/, ''))
    const ids = [query, ...houseKeysFromAssetCatalogIds([...(favoriteIds ?? []), ...(recentIds ?? [])])]
    const extra = new Set(ids.filter((id): id is string => Boolean(id && !known.has(id))))
    return extra.size ? [...ordered, ...Array.from(extra, id => houseCatalogEntry(describeHouse(id)))] : ordered
  }, [entries, ordered, filter.query, favoriteIds, recentIds])

  const filtered = useMemo(() => filterUnifiedAssets(availableEntries, {
    ...filter,
    favoritesOnly: mode === 'favorites',
    favoriteIds,
    recentIds: mode === 'recent' ? recentIds ?? [] : undefined,
  }), [availableEntries, favoriteIds, filter, mode, recentIds])

  const tagEntries = useMemo(() => filterUnifiedAssets(availableEntries, {
    role: filter.role, source: filter.source, place: filter.place,
  }), [availableEntries, filter.role, filter.source, filter.place])

  return { filter, setFilter, mode, setMode, filtered, tagEntries }
}

export function AssetPlaceTagFilters({ entries, place = 'all', tags = [], onPlace, onTags }: {
  entries: readonly UnifiedAssetEntry[]
  place?: UnifiedAssetFilter['place']
  tags?: readonly string[]
  onPlace: (place: AssetPlace | 'all') => void
  onTags: (tags: string[]) => void
}) {
  const options = useMemo(() => [...new Set(entries.flatMap(entry => entry.tags))]
    .sort((left, right) => left.localeCompare(right, 'zh-Hans')), [entries])

  return <>
    <div className="sw-lib-filter-row">
      <label className="sw-lib-select">
        <span>场所</span>
        <select aria-label="素材场所" value={place} onChange={event => onPlace(event.currentTarget.value as AssetPlace | 'all')}>
          <option value="all">全部场所</option>
          {PLACES.map(value => <option key={value} value={value}>{assetPlaceLabel(value)}</option>)}
        </select>
      </label>
      <label className="sw-lib-select">
        <span>标签</span>
        <select aria-label="按标签筛选" value="" onChange={event => {
          if (event.currentTarget.value) onTags([...tags, event.currentTarget.value])
        }}>
          <option value="">添加标签</option>
          {options.filter(option => !tags.includes(option)).map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
    </div>
    {tags.length > 0 && <div className="sw-lib-tag-bar" role="group" aria-label="已选标签">
      {tags.map(tag => <button key={tag} type="button" className="sw-lib-tag-chip" aria-pressed="true"
        aria-label={`移除标签 ${tag}`} onClick={() => onTags(tags.filter(value => value !== tag))}>
        {tag}<X size={11} aria-hidden="true" />
      </button>)}
    </div>}
  </>
}

export function AssetLibraryFilters({
  state, searchLabel, favoritesEnabled, recentEnabled,
}: {
  state: ReturnType<typeof useAssetLibraryFilters>
  searchLabel: string
  favoritesEnabled: boolean
  recentEnabled: boolean
}) {
  const { filter, setFilter, mode, setMode, tagEntries } = state
  const canReset = Boolean(filter.query || filter.tags?.length ||
    [filter.role, filter.source, filter.place].some(value => value && value !== 'all') || mode !== 'all')
  return <div className="sw-lib-filters">
    <div className="sw-lib-search-row">
      <label className="sw-lib-search-box">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label={searchLabel} placeholder="搜索名称、标签或建筑编号…" value={filter.query ?? ''}
          onChange={event => setFilter({ ...filter, query: event.currentTarget.value })} />
      </label>
      <button type="button" className="sw-button sw-lib-reset" disabled={!canReset}
        onClick={() => { setFilter({}); setMode('all') }}>清空筛选</button>
    </div>
    <div className="sw-lib-filter-row">
      <label className="sw-lib-select">
        <span>类别</span>
        <select aria-label="素材类别" value={filter.role ?? 'all'}
          onChange={event => setFilter({ ...filter, role: event.currentTarget.value as UnifiedAssetFilter['role'] })}>
          {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="sw-lib-select">
        <span>来源</span>
        <select aria-label="素材来源" value={filter.source ?? 'all'}
          onChange={event => setFilter({ ...filter, source: event.currentTarget.value as UnifiedAssetFilter['source'] })}>
          {SOURCES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
    <AssetPlaceTagFilters entries={tagEntries} place={filter.place} tags={filter.tags}
      onPlace={place => setFilter({ ...filter, place })} onTags={tags => setFilter({ ...filter, tags })} />
    {(favoritesEnabled || recentEnabled) && <div className="sw-lib-source-pills" role="group" aria-label="收藏与最近">
      {MODES.filter(([value]) => value === 'all' || (value === 'favorites' ? favoritesEnabled : recentEnabled)).map(([value, label]) =>
        <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>
      )}
    </div>}
  </div>
}
