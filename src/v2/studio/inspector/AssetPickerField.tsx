import { Box, DoorOpen, Layers, Plus, RotateCcw, Search, Sparkles, UserRound, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetUsageRole } from '@sceneweave/core'
import type { UnifiedAssetEntry, UnifiedAssetSource } from '../asset-catalog-types.js'
import { ROLE_LABELS } from '../pack-asset-metadata.js'

export interface AssetPickerFieldProps {
  label: string
  role: AssetUsageRole
  openingKind?: 'door' | 'window'
  surfaceTarget?: 'floor' | 'wall' | 'terrain' | 'path' | 'roof'
  entries: readonly UnifiedAssetEntry[]
  selectedId?: string | null
  selectedLabel?: string
  selectedThumb?: string
  disabled?: boolean
  onSelect: (entry: UnifiedAssetEntry) => void
  onClear?: () => void
  onOpenImport?: (defaultRole: AssetUsageRole) => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  defaultOpen?: boolean
}

type SourceTab = 'all' | 'cc0-pack' | 'builtin' | 'personal'

const SOURCE_TABS: readonly { key: SourceTab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'cc0-pack', label: 'CC0 3D' },
  { key: 'builtin', label: '内置' },
  { key: 'personal', label: '个人素材' },
]

function matchesSourceTab(source: UnifiedAssetSource, tab: SourceTab): boolean {
  if (tab === 'all') return true
  if (tab === 'builtin') return source === 'builtin-glb' || source === 'procedural'
  return source === tab
}

function RoleIcon({ role }: { role: AssetUsageRole }) {
  switch (role) {
    case 'door':
    case 'window':
      return <DoorOpen size={16} aria-hidden="true" />
    case 'surface':
      return <Layers size={16} aria-hidden="true" />
    case 'token':
      return <UserRound size={16} aria-hidden="true" />
    case 'architecture':
      return <Sparkles size={16} aria-hidden="true" />
    default:
      return <Box size={16} aria-hidden="true" />
  }
}

function PickerCard({
  entry,
  active,
  role,
  thumbUrl,
  onSelect,
  onRequestThumb,
  onThumbLoaded,
}: {
  entry: UnifiedAssetEntry
  active: boolean
  role: AssetUsageRole
  thumbUrl?: string
  onSelect: () => void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
  onThumbLoaded: (id: string, url: string) => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const requested = useRef(false)
  const displayThumb = entry.thumbnailUrl ?? thumbUrl

  useEffect(() => {
    if (displayThumb || !onRequestThumb || !entry.bakeModelUrl || requested.current) return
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
    }, { rootMargin: '80px' })
    observer.observe(node)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [displayThumb, entry, onRequestThumb, onThumbLoaded])

  return (
    <button
      ref={ref}
      type="button"
      className="sw-asset-picker-card"
      aria-pressed={active}
      title={`${entry.name}（${entry.sourceLabel}）`}
      onClick={onSelect}
    >
      <span className="sw-asset-picker-card-thumb">
        {displayThumb
          ? <img src={displayThumb} alt="" loading="lazy" decoding="async" />
          : <RoleIcon role={role} />}
        <span className="sw-asset-badge" data-source={entry.source}>{entry.sourceLabel}</span>
      </span>
      <span className="sw-asset-picker-card-name">{entry.name}</span>
    </button>
  )
}

export function AssetPickerField({
  label,
  role,
  openingKind,
  surfaceTarget,
  entries,
  selectedId,
  selectedLabel,
  selectedThumb,
  disabled,
  onSelect,
  onClear,
  onOpenImport,
  onRequestThumb,
  defaultOpen = false,
}: AssetPickerFieldProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [query, setQuery] = useState('')
  const [sourceTab, setSourceTab] = useState<SourceTab>('all')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [bakedThumbs, setBakedThumbs] = useState<Record<string, string>>({})

  const handleThumbLoaded = useMemo(() => (id: string, url: string) => {
    setBakedThumbs(prev => (prev[id] === url ? prev : { ...prev, [id]: url }))
  }, [])

  const roleEntries = useMemo(() => entries.filter(entry => {
    if (!entry.roles.includes(role)) return false
    if (openingKind && entry.openingKind && entry.openingKind !== openingKind) return false
    if (surfaceTarget && entry.surfaceTargets?.length && !entry.surfaceTargets.includes(surfaceTarget)) return false
    return true
  }), [entries, role, openingKind, surfaceTarget])

  const selectedEntry = useMemo(
    () => (selectedId ? roleEntries.find(item => item.id === selectedId) ?? entries.find(item => item.id === selectedId) : undefined),
    [entries, roleEntries, selectedId],
  )

  const quickTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of roleEntries) {
      for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .slice(0, 8)
      .map(([tag]) => tag)
  }, [roleEntries])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return roleEntries.filter(entry => {
      if (!matchesSourceTab(entry.source, sourceTab)) return false
      if (selectedTag && !entry.tags.includes(selectedTag)) return false
      if (!q) return true
      return entry.name.toLowerCase().includes(q)
        || entry.sourceLabel.toLowerCase().includes(q)
        || entry.tags.some(tag => tag.toLowerCase().includes(q))
        || (entry.openingStyle?.toLowerCase().includes(q) ?? false)
        || (entry.archSlot?.toLowerCase().includes(q) ?? false)
        || (entry.packId?.toLowerCase().includes(q) ?? false)
    })
  }, [roleEntries, query, sourceTab, selectedTag])

  const displayName = selectedLabel ?? selectedEntry?.name ?? `默认${ROLE_LABELS[role].label}`
  const displaySource = selectedEntry?.sourceLabel ?? '默认样式'
  const displayThumb = selectedThumb ?? selectedEntry?.thumbnailUrl ?? (selectedEntry ? bakedThumbs[selectedEntry.id] : undefined)

  return (
    <div className="sw-asset-picker">
      <div className="sw-asset-picker-label">
        <span>{label}</span>
        <span>{roleEntries.length} 款可选</span>
      </div>
      <div className="sw-asset-picker-current">
        <span className="sw-asset-picker-thumb">
          {displayThumb
            ? <img src={displayThumb} alt="" decoding="async" />
            : <RoleIcon role={role} />}
        </span>
        <div className="sw-asset-picker-meta">
          <strong title={displayName}>{displayName}</strong>
          <small>{displaySource}</small>
        </div>
        <div className="sw-asset-picker-actions">
          {onClear && selectedId && (
            <button
              type="button"
              className="sw-button"
              title="重置为默认款式"
              aria-label="重置默认"
              disabled={disabled}
              onClick={onClear}
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="sw-button"
            disabled={disabled}
            aria-expanded={open}
            onClick={() => setOpen(prev => !prev)}
          >
            {open ? '收起' : '更换款式'}
          </button>
        </div>
      </div>
      {open && !disabled && (
        <div className="sw-asset-picker-panel" role="region" aria-label={`${label}选择列表`}>
          <div className="sw-asset-picker-toolbar">
            <div className="sw-asset-picker-search-row">
              <Search size={13} aria-hidden="true" style={{ color: 'var(--sw-muted)', flex: 'none' }} />
              <input
                type="search"
                aria-label={`搜索${label}`}
                placeholder="搜索名称或标签…"
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
              />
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
              {onOpenImport && (
                <button
                  type="button"
                  className="sw-button"
                  title={`导入${ROLE_LABELS[role].label}`}
                  onClick={() => onOpenImport(role)}
                  style={{ minHeight: 28, paddingInline: 7, whiteSpace: 'nowrap', color: 'var(--sw-gold)', borderColor: 'var(--sw-line-strong)' }}
                >
                  <Plus size={13} aria-hidden="true" /> 导入
                </button>
              )}
            </div>
            <div className="sw-asset-source-tabs" role="group" aria-label="来源筛选">
              {SOURCE_TABS.map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  aria-pressed={sourceTab === tab.key}
                  onClick={() => setSourceTab(tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {quickTags.length > 0 && (
              <div className="sw-asset-tag-chips" role="group" aria-label="快速标签">
                {quickTags.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    className="sw-asset-tag-chip"
                    aria-pressed={selectedTag === tag}
                    onClick={() => setSelectedTag(prev => (prev === tag ? null : tag))}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="sw-asset-picker-grid">
            {filtered.length === 0 ? (
              <p className="sw-asset-picker-empty">没有匹配的素材。可以放宽筛选条件，或点击「导入」添加本地素材。</p>
            ) : filtered.map(entry => (
              <PickerCard
                key={entry.id}
                entry={entry}
                active={entry.id === selectedId}
                role={role}
                thumbUrl={bakedThumbs[entry.id]}
                onRequestThumb={onRequestThumb}
                onThumbLoaded={handleThumbLoaded}
                onSelect={() => {
                  onSelect(entry)
                  setOpen(false)
                }}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
