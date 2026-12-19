import { Box, DoorOpen, Layers, Plus, Search, Sparkles, Star, Tag, UserRound, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetUsageRole } from '@sceneweave/core'
import type { UnifiedAssetEntry, UnifiedAssetSource } from './asset-catalog-types.js'
import { PRESET_ASSET_TAGS } from './pack-asset-metadata.js'
import './asset-library-ui.css'

type RoleTab = 'all' | 'prop' | 'token' | 'opening' | 'architecture' | 'surface'
type SourceFilter = 'all' | 'cc0-pack' | 'builtin' | 'personal'

const ROLE_TABS: readonly { key: RoleTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'prop', label: '物件' },
  { key: 'token', label: '棋子' },
  { key: 'opening', label: '门窗' },
  { key: 'architecture', label: '建筑构件' },
  { key: 'surface', label: '材质' },
]

const SOURCE_FILTERS: readonly { key: SourceFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'cc0-pack', label: 'CC0 3D' },
  { key: 'builtin', label: '内置' },
  { key: 'personal', label: '个人' },
]

function matchesRoleTab(entry: UnifiedAssetEntry, tab: RoleTab): boolean {
  if (tab === 'all') return true
  if (tab === 'opening') return entry.roles.includes('door') || entry.roles.includes('window')
  return entry.roles.includes(tab)
}

function matchesSourceFilter(source: UnifiedAssetSource, filter: SourceFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'builtin') return source === 'builtin-glb' || source === 'procedural'
  return source === filter
}

function EntryIcon({ entry }: { entry: UnifiedAssetEntry }) {
  if (entry.roles.includes('surface')) return <Layers size={20} aria-hidden="true" />
  if (entry.roles.includes('door') || entry.roles.includes('window')) return <DoorOpen size={20} aria-hidden="true" />
  if (entry.roles.includes('token')) return <UserRound size={20} aria-hidden="true" />
  if (entry.roles.includes('architecture')) return <Sparkles size={20} aria-hidden="true" />
  return <Box size={20} aria-hidden="true" />
}

function LibraryCard({
  entry,
  active,
  favorite,
  bakedThumb,
  onClick,
  onToggleFavorite,
  onEditPersonal,
  onRequestThumb,
  onThumbLoaded,
}: {
  entry: UnifiedAssetEntry
  active: boolean
  favorite: boolean
  bakedThumb?: string
  onClick: () => void
  onToggleFavorite?: () => void
  onEditPersonal?: () => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onThumbLoaded: (id: string, url: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const requested = useRef(false)
  const thumb = entry.thumbnailUrl ?? bakedThumb

  useEffect(() => {
    if (thumb || !onRequestThumb || !entry.bakeModelUrl || requested.current) return
    const node = ref.current
    if (!node) return
    let cancelled = false
    const run = () => {
      if (requested.current || cancelled) return
      requested.current = true
      void onRequestThumb(entry).then(url => {
        if (!cancelled && url) onThumbLoaded(entry.id, url)
      }).catch(() => {})
    }
    if (typeof IntersectionObserver === 'undefined') {
      run()
      return () => { cancelled = true }
    }
    const observer = new IntersectionObserver(items => {
      if (items.some(item => item.isIntersecting)) {
        observer.disconnect()
        run()
      }
    }, { rootMargin: '100px' })
    observer.observe(node)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [thumb, entry, onRequestThumb, onThumbLoaded])

  return (
    <div ref={ref} className="sw-lib-card" data-active={active ? 'true' : 'false'}>
      <button type="button" className="sw-lib-card-main" onClick={onClick} title={`${entry.name}（${entry.sourceLabel}）`}>
        <span className="sw-lib-card-thumb">
          {thumb
            ? <img src={thumb} alt="" loading="lazy" decoding="async" />
            : <EntryIcon entry={entry} />}
          <span className="sw-lib-card-badge" data-source={entry.source}>{entry.sourceLabel}</span>
        </span>
        <span className="sw-lib-card-name">{entry.name}</span>
      </button>
      <div className="sw-lib-card-tools">
        {entry.source === 'personal' && onEditPersonal && (
          <button
            type="button"
            className="sw-lib-card-icon-btn"
            aria-label={`编辑「${entry.name}」标签与用途`}
            title="编辑标签与用途"
            onClick={event => {
              event.stopPropagation()
              onEditPersonal()
            }}
          >
            <Tag size={11} aria-hidden="true" />
          </button>
        )}
        {onToggleFavorite && (
          <button
            type="button"
            className="sw-lib-card-icon-btn"
            aria-label={favorite ? '取消收藏' : '收藏'}
            aria-pressed={favorite}
            title={favorite ? '取消收藏' : '收藏'}
            onClick={event => {
              event.stopPropagation()
              onToggleFavorite()
            }}
          >
            <Star size={11} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>
    </div>
  )
}

export interface AssetLibraryPanelProps {
  entries: readonly UnifiedAssetEntry[]
  activeEntryId?: string | null
  favoriteIds?: ReadonlySet<string>
  defaultRoleTab?: RoleTab
  furnitureSetsSlot?: ReactNode
  tokenControlsSlot?: ReactNode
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
  defaultRoleTab = 'all',
  furnitureSetsSlot,
  tokenControlsSlot,
  onSelectPlaceEntry,
  onSelectOpeningEntry,
  onSelectSurfaceEntry,
  onOpenImport,
  onToggleFavorite,
  onEditPersonalEntry,
  onRequestThumb,
}: AssetLibraryPanelProps) {
  const [roleTab, setRoleTab] = useState<RoleTab>(defaultRoleTab)
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [showTags, setShowTags] = useState(false)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [bakedThumbs, setBakedThumbs] = useState<Record<string, string>>({})

  const handleThumbLoaded = useMemo(() => (id: string, url: string) => {
    setBakedThumbs(prev => (prev[id] === url ? prev : { ...prev, [id]: url }))
  }, [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(entry => {
      if (!matchesRoleTab(entry, roleTab)) return false
      if (!matchesSourceFilter(entry.source, sourceFilter)) return false
      if (favoritesOnly && !favoriteIds?.has(entry.id)) return false
      if (selectedTags.length > 0 && !selectedTags.every(tag => entry.tags.includes(tag))) return false
      if (!q) return true
      return entry.name.toLowerCase().includes(q)
        || entry.sourceLabel.toLowerCase().includes(q)
        || entry.tags.some(tag => tag.toLowerCase().includes(q))
        || (entry.propCategory?.toLowerCase().includes(q) ?? false)
        || (entry.packId?.toLowerCase().includes(q) ?? false)
    })
  }, [entries, roleTab, sourceFilter, favoritesOnly, favoriteIds, selectedTags, query])

  function handleSelectEntry(entry: UnifiedAssetEntry) {
    if (roleTab === 'opening' && (entry.roles.includes('door') || entry.roles.includes('window'))) {
      onSelectOpeningEntry(entry)
      return
    }
    if (roleTab === 'surface' && entry.roles.includes('surface')) {
      onSelectSurfaceEntry(entry)
      return
    }
    if (entry.roles.includes('prop') || entry.roles.includes('token') || entry.roles.includes('architecture')) {
      onSelectPlaceEntry(entry)
    } else if (entry.roles.includes('door') || entry.roles.includes('window')) {
      onSelectOpeningEntry(entry)
    } else if (entry.roles.includes('surface')) {
      onSelectSurfaceEntry(entry)
    } else {
      onSelectPlaceEntry(entry)
    }
  }

  function importDefaultRole(): AssetUsageRole {
    if (roleTab === 'opening') return 'door'
    if (roleTab === 'surface') return 'surface'
    if (roleTab === 'token') return 'token'
    if (roleTab === 'architecture') return 'architecture'
    return 'prop'
  }

  function toggleTag(tag: string) {
    setSelectedTags(prev => (prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]))
  }

  return (
    <section className="sw-lib-panel" aria-label="统一素材库">
      <header className="sw-lib-header">
        <h3>素材库（{filtered.length}）</h3>
        <button
          type="button"
          className="sw-button sw-lib-import-btn"
          onClick={() => onOpenImport(importDefaultRole())}
        >
          <Plus size={13} aria-hidden="true" /> 导入素材
        </button>
      </header>

      <div className="sw-lib-role-tabs" role="group" aria-label="素材用途分类">
        {ROLE_TABS.map(tab => (
          <button
            key={tab.key}
            type="button"
            aria-pressed={roleTab === tab.key}
            onClick={() => setRoleTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="sw-lib-search-row">
        <div className="sw-lib-search-box">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索素材"
            placeholder="搜索名称或标签…"
            value={query}
            onChange={event => setQuery(event.currentTarget.value)}
          />
        </div>
        {query && (
          <button
            type="button"
            className="sw-button"
            aria-label="清空搜索"
            onClick={() => setQuery('')}
            style={{ minHeight: 28, paddingInline: 6 }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="sw-button"
          aria-pressed={showTags}
          aria-label="按标签筛选"
          title="按标签筛选"
          onClick={() => setShowTags(prev => !prev)}
          style={{ minHeight: 28, paddingInline: 6 }}
        >
          <Tag size={13} aria-hidden="true" />
          {selectedTags.length > 0 && <span style={{ fontSize: '.68rem' }}>{selectedTags.length}</span>}
        </button>
        {onToggleFavorite && (
          <button
            type="button"
            className="sw-button"
            aria-pressed={favoritesOnly}
            aria-label="仅看收藏"
            title="仅看收藏"
            onClick={() => setFavoritesOnly(prev => !prev)}
            style={{ minHeight: 28, paddingInline: 6 }}
          >
            <Star size={13} aria-hidden="true" fill={favoritesOnly ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>

      <div className="sw-lib-filter-row">
        <div className="sw-lib-source-pills" role="group" aria-label="来源筛选">
          {SOURCE_FILTERS.map(item => (
            <button
              key={item.key}
              type="button"
              aria-pressed={sourceFilter === item.key}
              onClick={() => setSourceFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {showTags && (
        <div className="sw-lib-tag-bar" role="group" aria-label="标签筛选">
          {PRESET_ASSET_TAGS.map(tag => (
            <button
              key={tag}
              type="button"
              className="sw-lib-tag-chip"
              aria-pressed={selectedTags.includes(tag)}
              onClick={() => toggleTag(tag)}
            >
              {tag}
            </button>
          ))}
          {selectedTags.length > 0 && (
            <button type="button" className="sw-lib-tag-chip" onClick={() => setSelectedTags([])}>
              清除
            </button>
          )}
        </div>
      )}

      {(roleTab === 'all' || roleTab === 'prop') && furnitureSetsSlot}
      {(roleTab === 'all' || roleTab === 'token') && tokenControlsSlot}

      <div className="sw-lib-results">
        {filtered.length === 0 ? (
          <p className="sw-lib-empty">
            没有找到匹配的素材。<br />
            可以放宽筛选条件，或点击「+ 导入素材」添加本地模型 / 贴图。
          </p>
        ) : (
          <div className="sw-lib-grid">
            {filtered.map(entry => (
              <LibraryCard
                key={entry.id}
                entry={entry}
                active={entry.id === activeEntryId}
                favorite={Boolean(favoriteIds?.has(entry.id))}
                bakedThumb={bakedThumbs[entry.id]}
                onRequestThumb={onRequestThumb}
                onThumbLoaded={handleThumbLoaded}
                onClick={() => handleSelectEntry(entry)}
                onToggleFavorite={onToggleFavorite ? () => onToggleFavorite(entry.id) : undefined}
                onEditPersonal={onEditPersonalEntry ? () => onEditPersonalEntry(entry) : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
