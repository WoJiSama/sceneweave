import { Plus } from 'lucide-react'
import type { AssetUsageRole, WeatheringLevel } from '@sceneweave/core'
import type { UnifiedAssetEntry, UnifiedAssetFilter } from './asset-catalog-types.js'
import { AssetLibraryCard } from './AssetLibraryCard.js'
import { AssetLibraryFilters, useAssetLibraryFilters } from './AssetLibraryFilters.js'
import './asset-library-ui.css'

export interface AssetLibraryPanelProps {
  entries: readonly UnifiedAssetEntry[]
  activeEntryId?: string | null
  favoriteIds?: ReadonlySet<string>
  recentIds?: readonly string[]
  defaultRoleTab?: UnifiedAssetFilter['role']
  packId?: string
  weatheringLevel?: WeatheringLevel
  onSelectPlaceEntry: (entry: UnifiedAssetEntry) => void
  onSelectOpeningEntry: (entry: UnifiedAssetEntry) => void
  onSelectSurfaceEntry: (entry: UnifiedAssetEntry) => void
  onOpenImport: (defaultRole: AssetUsageRole) => void
  onToggleFavorite?: (entryId: string) => void
  onEditPersonalEntry?: (entry: UnifiedAssetEntry) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
}

export function AssetLibraryPanel({
  entries,
  activeEntryId,
  favoriteIds,
  recentIds,
  defaultRoleTab,
  packId,
  weatheringLevel,
  onSelectPlaceEntry,
  onSelectOpeningEntry,
  onSelectSurfaceEntry,
  onOpenImport,
  onToggleFavorite,
  onEditPersonalEntry,
  onRequestThumb,
}: AssetLibraryPanelProps) {
  const filters = useAssetLibraryFilters(entries, favoriteIds, recentIds, defaultRoleTab)
  const { filtered, filter } = filters
  const role = filter.role

  function handleSelectEntry(entry: UnifiedAssetEntry) {
    const opening = entry.roles.includes('door') || entry.roles.includes('window')
    const surface = entry.roles.includes('surface')
    const prop = entry.roles.includes('prop') || entry.roles.includes('token')
    if (surface && role === 'surface') onSelectSurfaceEntry(entry)
    else if (opening && (role === 'opening' || !prop)) onSelectOpeningEntry(entry)
    else if (surface && !prop) onSelectSurfaceEntry(entry)
    else onSelectPlaceEntry(entry)
  }

  function importDefaultRole(): AssetUsageRole {
    if (role === 'opening') return 'door'
    if (role === 'surface' || role === 'token' || role === 'architecture') return role
    return 'prop'
  }

  return <section className="sw-lib-panel" aria-label="统一素材库">
    <header className="sw-lib-header">
      <h3>素材库（{filtered.length}）</h3>
      <button type="button" className="sw-button sw-lib-import-btn" onClick={() => onOpenImport(importDefaultRole())}>
        <Plus size={13} aria-hidden="true" /> 导入素材
      </button>
    </header>
    <AssetLibraryFilters state={filters} searchLabel="搜索素材"
      favoritesEnabled={Boolean(onToggleFavorite)} recentEnabled={Boolean(recentIds)} />
    <div className="sw-lib-results">
      {filtered.length === 0 ? <p className="sw-lib-empty" role="status">没有匹配的素材。</p> :
        <div className="sw-lib-grid">
          {filtered.map(entry => <AssetLibraryCard key={entry.id} entry={entry} active={entry.id === activeEntryId}
            favorite={Boolean(favoriteIds?.has(entry.id))} packId={packId} weatheringLevel={weatheringLevel}
            onRequestThumb={onRequestThumb} onSelect={() => handleSelectEntry(entry)}
            onToggleFavorite={onToggleFavorite ? () => onToggleFavorite(entry.id) : undefined}
            onEditPersonal={onEditPersonalEntry ? () => onEditPersonalEntry(entry) : undefined} />)}
        </div>}
    </div>
  </section>
}
