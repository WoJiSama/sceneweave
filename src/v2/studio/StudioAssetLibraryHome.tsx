import { Box, CheckCircle2, Download, DoorOpen, Layers, Plus, Search, Sparkles, Star, Trash2, TriangleAlert, Upload, UserRound, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetUsageRole, PropV2 } from '@sceneweave/core'
import type { InstalledPackSummary, UnifiedAssetEntry, UnifiedAssetSource } from './asset-catalog-types.js'
import { PRESET_ASSET_TAGS, ROLE_LABELS } from './pack-asset-metadata.js'
import { notifyToast } from './feedback.js'
import './inspector/inspector.css'
import './asset-library-ui.css'

type RoleTab = 'all' | 'prop' | 'token' | 'opening' | 'architecture' | 'surface'
type SourceFilter = 'all' | 'cc0-pack' | 'builtin' | 'personal'

const ROLE_TABS: readonly { key: RoleTab; label: string }[] = [
  { key: 'all', label: '全部素材' },
  { key: 'prop', label: '物件摆件' },
  { key: 'token', label: '棋子' },
  { key: 'opening', label: '门窗' },
  { key: 'architecture', label: '建筑构件' },
  { key: 'surface', label: '表面材质' },
]

const SOURCE_FILTERS: readonly { key: SourceFilter; label: string }[] = [
  { key: 'all', label: '全部来源' },
  { key: 'cc0-pack', label: 'CC0 3D' },
  { key: 'builtin', label: '内置' },
  { key: 'personal', label: '个人素材' },
]

const ALL_ROLES: readonly AssetUsageRole[] = ['prop', 'token', 'door', 'window', 'architecture', 'surface']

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

function EntryIcon({ entry, size = 24 }: { entry: UnifiedAssetEntry; size?: number }) {
  if (entry.roles.includes('surface')) return <Layers size={size} aria-hidden="true" />
  if (entry.roles.includes('door') || entry.roles.includes('window')) return <DoorOpen size={size} aria-hidden="true" />
  if (entry.roles.includes('token')) return <UserRound size={size} aria-hidden="true" />
  if (entry.roles.includes('architecture')) return <Sparkles size={size} aria-hidden="true" />
  return <Box size={size} aria-hidden="true" />
}

function HomeCard({
  entry,
  active,
  favorite,
  bakedThumb,
  onSelect,
  onToggleFavorite,
  onRequestThumb,
  onThumbLoaded,
}: {
  entry: UnifiedAssetEntry
  active: boolean
  favorite: boolean
  bakedThumb?: string
  onSelect: () => void
  onToggleFavorite?: () => void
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
    }, { rootMargin: '140px' })
    observer.observe(node)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [thumb, entry, onRequestThumb, onThumbLoaded])

  return (
    <div ref={ref} className="sw-lib-card" data-active={active ? 'true' : 'false'}>
      <button type="button" className="sw-lib-card-main" onClick={onSelect} title={entry.name}>
        <span className="sw-lib-card-thumb">
          {thumb
            ? <img src={thumb} alt="" loading="lazy" decoding="async" />
            : <EntryIcon entry={entry} />}
          <span className="sw-lib-card-badge" data-source={entry.source}>{entry.sourceLabel}</span>
        </span>
        <span className="sw-lib-card-name">{entry.name}</span>
      </button>
      {onToggleFavorite && (
        <div className="sw-lib-card-tools">
          <button
            type="button"
            className="sw-lib-card-icon-btn"
            aria-label={favorite ? '取消收藏' : '收藏'}
            aria-pressed={favorite}
            onClick={event => {
              event.stopPropagation()
              onToggleFavorite()
            }}
          >
            <Star size={11} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
          </button>
        </div>
      )}
    </div>
  )
}

export interface PersonalAssetUpdatePatch {
  name: string
  roles: AssetUsageRole[]
  tags: string[]
  defaultSizeMm?: PropV2['sizeMm']
  tileSizeMm?: number
}

export interface StudioAssetLibraryHomeProps {
  entries: readonly UnifiedAssetEntry[]
  packSummaries?: readonly InstalledPackSummary[]
  favoriteIds?: ReadonlySet<string>
  busy?: boolean
  onOpenImport: () => void
  onExportLibraryZip?: () => void
  onImportLibraryZip?: (file: File) => void
  onToggleFavorite?: (entryId: string) => void
  onUpdatePersonalItem?: (personalItemId: string, patch: PersonalAssetUpdatePatch) => Promise<void> | void
  onDeletePersonalItem?: (personalItemId: string) => Promise<void> | void
  onRequestThumb?: (entry: UnifiedAssetEntry) => Promise<string | undefined>
}

export function StudioAssetLibraryHome({
  entries,
  packSummaries,
  favoriteIds,
  busy,
  onOpenImport,
  onExportLibraryZip,
  onImportLibraryZip,
  onToggleFavorite,
  onUpdatePersonalItem,
  onDeletePersonalItem,
  onRequestThumb,
}: StudioAssetLibraryHomeProps) {
  const zipInputRef = useRef<HTMLInputElement>(null)
  const [roleTab, setRoleTab] = useState<RoleTab>('all')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [bakedThumbs, setBakedThumbs] = useState<Record<string, string>>({})

  // Personal item inline edit state
  const [editName, setEditName] = useState('')
  const [editRoles, setEditRoles] = useState<AssetUsageRole[]>([])
  const [editTags, setEditTags] = useState<string[]>([])
  const [newTag, setNewTag] = useState('')
  const [editWidthM, setEditWidthM] = useState('1')
  const [editDepthM, setEditDepthM] = useState('1')
  const [editHeightM, setEditHeightM] = useState('1')
  const [editTileM, setEditTileM] = useState('2.4')
  const [confirmDelete, setConfirmDelete] = useState(false)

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

  const selectedEntry = useMemo(
    () => (selectedId ? entries.find(item => item.id === selectedId) ?? null : null),
    [entries, selectedId],
  )

  useEffect(() => {
    if (!selectedEntry) return
    setEditName(selectedEntry.name)
    setEditRoles([...selectedEntry.roles])
    setEditTags([...selectedEntry.tags])
    setNewTag('')
    setEditWidthM(selectedEntry.sizeMm ? String(Number((selectedEntry.sizeMm.width / 1000).toFixed(3))) : '1')
    setEditDepthM(selectedEntry.sizeMm ? String(Number((selectedEntry.sizeMm.depth / 1000).toFixed(3))) : '1')
    setEditHeightM(selectedEntry.sizeMm ? String(Number((selectedEntry.sizeMm.height / 1000).toFixed(3))) : '1')
    setEditTileM(selectedEntry.tileSizeMm ? String(Number((selectedEntry.tileSizeMm / 1000).toFixed(3))) : '2.4')
    setConfirmDelete(false)
  }, [selectedEntry])

  function toggleFilterTag(tag: string) {
    setSelectedTags(prev => (prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]))
  }

  function addEditTag(raw: string) {
    const pieces = raw.split(/[,，]/).map(item => item.trim()).filter(Boolean)
    if (!pieces.length) return
    setEditTags(prev => {
      const next = [...prev]
      for (const piece of pieces) {
        if (!next.includes(piece)) next.push(piece)
      }
      return next
    })
    setNewTag('')
  }

  async function savePersonalEdits() {
    if (!selectedEntry?.personalItemId || !onUpdatePersonalItem) return
    if (!editRoles.length) {
      notifyToast('请至少勾选一个素材用途。', { tone: 'warning' })
      return
    }
    const name = editName.trim() || selectedEntry.name
    const widthMm = Math.round(Number(editWidthM) * 1000)
    const depthMm = Math.round(Number(editDepthM) * 1000)
    const heightMm = Math.round(Number(editHeightM) * 1000)
    const tileSizeMm = Math.round(Number(editTileM) * 1000)

    await onUpdatePersonalItem(selectedEntry.personalItemId, {
      name,
      roles: editRoles,
      tags: editTags,
      ...(Number.isFinite(widthMm) && widthMm >= 50 && Number.isFinite(depthMm) && depthMm >= 50 && Number.isFinite(heightMm) && heightMm >= 20
        ? { defaultSizeMm: { width: widthMm, depth: depthMm, height: heightMm } }
        : {}),
      ...(editRoles.includes('surface') && Number.isFinite(tileSizeMm) && tileSizeMm >= 100
        ? { tileSizeMm }
        : {}),
    })
    notifyToast(`已更新「${name}」`, { tone: 'info' })
  }

  return (
    <>
      <header className="sw-home-hero sw-token-hero">
        <div>
          <h1>素材库</h1>
          <p>统一管理外部 CC0 3D 素材包、内置门窗与模型，以及你导入打标的个人模型、贴图与材质。</p>
        </div>
        <div className="sw-home-actions">
          <button type="button" className="sw-button sw-button-primary" disabled={busy} onClick={onOpenImport}>
            <Plus size={17} aria-hidden="true" /> 导入本地素材并打标
          </button>
          {onExportLibraryZip && (
            <button type="button" className="sw-button" disabled={busy} onClick={onExportLibraryZip}>
              <Download size={16} aria-hidden="true" /> 导出素材库 ZIP
            </button>
          )}
          {onImportLibraryZip && (
            <>
              <button type="button" className="sw-button" disabled={busy} onClick={() => zipInputRef.current?.click()}>
                <Upload size={16} aria-hidden="true" /> 导入素材库 ZIP
              </button>
              <input
                ref={zipInputRef}
                type="file"
                accept=".zip"
                hidden
                disabled={busy}
                onChange={event => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (file) onImportLibraryZip(file)
                }}
              />
            </>
          )}
        </div>
      </header>

      <section className="sw-home-section" aria-label="外部素材包状态">
        {packSummaries && packSummaries.length > 0 ? (
          <div className="sw-home-lib-packs">
            {packSummaries.map(pack => (
              <div key={`${pack.packId}-${pack.version}`} className="sw-home-lib-pack-card" data-installed={pack.installed ? 'true' : 'false'}>
                <div className="sw-home-lib-pack-info">
                  <strong>
                    {pack.installed
                      ? <CheckCircle2 size={16} style={{ color: '#93d2bd' }} aria-hidden="true" />
                      : <TriangleAlert size={16} style={{ color: 'var(--sw-danger)' }} aria-hidden="true" />}
                    {pack.packId} <small>{pack.version}</small>
                  </strong>
                  <small>
                    {pack.installed
                      ? `${pack.license} · ${pack.attribution}`
                      : '未检测到本地外部资源包。请在项目根目录执行 npm run assets:sync 同步素材。'}
                  </small>
                </div>
                {pack.installed && (
                  <div className="sw-home-lib-pack-stats">
                    <span className="sw-home-lib-stat">{pack.variantCount || pack.modelCount} 物件模型</span>
                    <span className="sw-home-lib-stat">{pack.archCount} 建筑构件</span>
                    <span className="sw-home-lib-stat">{pack.surfaceCount} PBR 材质</span>
                    <span className="sw-home-lib-stat">{pack.tokenCount} 棋子</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="sw-home-lib-packs">
            <div className="sw-home-lib-pack-card" data-installed="false">
              <div className="sw-home-lib-pack-info">
                <strong>
                  <TriangleAlert size={16} style={{ color: 'var(--sw-danger)' }} aria-hidden="true" />
                  外部素材包未加载
                </strong>
                <small>如需启用完整 CC0 3D 物件、门窗与 PBR 材质，请运行 <code>npm run assets:sync</code>。</small>
              </div>
            </div>
          </div>
        )}

        <div className="sw-home-lib-toolbar">
          <div className="sw-home-lib-toolbar-row">
            <div className="sw-home-lib-role-tabs" role="group" aria-label="用途筛选">
              {ROLE_TABS.map(tab => (
                <button key={tab.key} type="button" aria-pressed={roleTab === tab.key} onClick={() => setRoleTab(tab.key)}>
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="sw-lib-search-box" style={{ maxWidth: 280, marginLeft: 'auto' }}>
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索全部素材"
                placeholder="搜索名称、标签、类别…"
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
              />
            </div>
            {onToggleFavorite && (
              <button type="button" className="sw-button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(prev => !prev)}>
                <Star size={14} aria-hidden="true" fill={favoritesOnly ? 'currentColor' : 'none'} /> 仅收藏
              </button>
            )}
          </div>

          <div className="sw-home-lib-toolbar-row">
            <div className="sw-lib-source-pills" role="group" aria-label="来源筛选">
              {SOURCE_FILTERS.map(item => (
                <button key={item.key} type="button" aria-pressed={sourceFilter === item.key} onClick={() => setSourceFilter(item.key)}>
                  {item.label}
                </button>
              ))}
            </div>
            <span className="sw-muted" style={{ fontSize: '.78rem', marginLeft: 'auto' }}>
              共 {filtered.length} / {entries.length} 项
            </span>
          </div>

          <div className="sw-asset-tag-chips" role="group" aria-label="标签筛选">
            {PRESET_ASSET_TAGS.map(tag => (
              <button
                key={tag}
                type="button"
                className="sw-lib-tag-chip"
                aria-pressed={selectedTags.includes(tag)}
                onClick={() => toggleFilterTag(tag)}
              >
                {tag}
              </button>
            ))}
            {selectedTags.length > 0 && (
              <button type="button" className="sw-lib-tag-chip" onClick={() => setSelectedTags([])}>
                清空标签
              </button>
            )}
          </div>
        </div>

        <div className="sw-home-lib-layout" data-detail={selectedEntry ? 'true' : 'false'}>
          <div>
            {filtered.length === 0 ? (
              <p className="sw-empty-state">没有匹配的素材。可以调整筛选条件，或点击「导入本地素材并打标」。</p>
            ) : (
              <div className="sw-home-lib-grid">
                {filtered.map(entry => (
                  <HomeCard
                    key={entry.id}
                    entry={entry}
                    active={entry.id === selectedId}
                    favorite={Boolean(favoriteIds?.has(entry.id))}
                    bakedThumb={bakedThumbs[entry.id]}
                    onRequestThumb={onRequestThumb}
                    onThumbLoaded={handleThumbLoaded}
                    onSelect={() => setSelectedId(entry.id)}
                    onToggleFavorite={onToggleFavorite ? () => onToggleFavorite(entry.id) : undefined}
                  />
                ))}
              </div>
            )}
          </div>

          {selectedEntry && (
            <aside className="sw-home-lib-detail" aria-label="素材详情">
              <div className="sw-home-lib-detail-header">
                <h3>{selectedEntry.name}</h3>
                <button type="button" className="sw-icon-button" style={{ width: 28, minHeight: 28 }} aria-label="关闭详情" onClick={() => setSelectedId(null)}>
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              <div className="sw-home-lib-detail-preview">
                {(selectedEntry.thumbnailUrl ?? bakedThumbs[selectedEntry.id])
                  ? <img src={selectedEntry.thumbnailUrl ?? bakedThumbs[selectedEntry.id]} alt={selectedEntry.name} />
                  : <EntryIcon entry={selectedEntry} size={42} />}
              </div>

              <div className="sw-home-lib-detail-meta">
                <span>来源：<strong>{selectedEntry.sourceLabel}</strong></span>
                {selectedEntry.packId && <span>所属包：<strong>{selectedEntry.packId}</strong></span>}
                {selectedEntry.license && <span>许可协议：<strong>{selectedEntry.license}</strong></span>}
                {selectedEntry.sizeMm && (
                  <span>
                    尺寸：<strong>
                      {(selectedEntry.sizeMm.width / 1000).toFixed(2)} × {(selectedEntry.sizeMm.depth / 1000).toFixed(2)} × {(selectedEntry.sizeMm.height / 1000).toFixed(2)} m
                    </strong>
                  </span>
                )}
                {selectedEntry.tileSizeMm && (
                  <span>平铺：<strong>{(selectedEntry.tileSizeMm / 1000).toFixed(2)} m</strong></span>
                )}
              </div>

              <div className="sw-asset-tag-chips">
                {selectedEntry.roles.map(role => (
                  <span key={role} className="sw-lib-tag-chip" aria-pressed="true">{ROLE_LABELS[role].label}</span>
                ))}
                {selectedEntry.tags.map(tag => (
                  <span key={tag} className="sw-lib-tag-chip">{tag}</span>
                ))}
              </div>

              {selectedEntry.source === 'personal' && selectedEntry.personalItemId && (onUpdatePersonalItem || onDeletePersonalItem) && (
                <div className="sw-inspector-stack" style={{ paddingTop: 8, borderTop: '1px solid var(--sw-line)' }}>
                  <label className="sw-field">
                    <span>名称</span>
                    <input type="text" maxLength={100} value={editName} disabled={busy}
                      onChange={event => setEditName(event.currentTarget.value)} />
                  </label>

                  <div className="sw-length-field">
                    <span>用途（可多选）</span>
                    <div className="sw-asset-tag-chips">
                      {ALL_ROLES.map(role => (
                        <button
                          key={role}
                          type="button"
                          className="sw-lib-tag-chip"
                          aria-pressed={editRoles.includes(role)}
                          disabled={busy}
                          onClick={() => setEditRoles(prev => (prev.includes(role) ? prev.filter(r => r !== role) : [...prev, role]))}
                        >
                          {ROLE_LABELS[role].label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="sw-length-field">
                    <span>标签</span>
                    <div className="sw-asset-tag-chips">
                      {PRESET_ASSET_TAGS.map(tag => (
                        <button
                          key={tag}
                          type="button"
                          className="sw-lib-tag-chip"
                          aria-pressed={editTags.includes(tag)}
                          disabled={busy}
                          onClick={() => setEditTags(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]))}
                        >
                          {tag}
                        </button>
                      ))}
                      {editTags.filter(tag => !(PRESET_ASSET_TAGS as readonly string[]).includes(tag)).map(tag => (
                        <span key={tag} className="sw-lib-tag-chip" aria-pressed="true">
                          {tag}
                          <button type="button" aria-label={`移除 ${tag}`} onClick={() => setEditTags(prev => prev.filter(t => t !== tag))}>
                            <X size={10} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="sw-import-tag-input-row">
                      <input
                        type="text"
                        value={newTag}
                        disabled={busy}
                        placeholder="新增标签…"
                        onChange={event => setNewTag(event.currentTarget.value)}
                        onKeyDown={event => {
                          if (event.nativeEvent.isComposing) return
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            addEditTag(newTag)
                          }
                        }}
                      />
                      <button type="button" className="sw-button" disabled={busy || !newTag.trim()} onClick={() => addEditTag(newTag)}>
                        添加
                      </button>
                    </div>
                  </div>

                  <div className="sw-inspector-grid-3">
                    <label className="sw-field">
                      <span>宽(m)</span>
                      <input type="number" step="0.05" min="0.05" value={editWidthM} disabled={busy}
                        onChange={event => setEditWidthM(event.currentTarget.value)} />
                    </label>
                    <label className="sw-field">
                      <span>深(m)</span>
                      <input type="number" step="0.05" min="0.05" value={editDepthM} disabled={busy}
                        onChange={event => setEditDepthM(event.currentTarget.value)} />
                    </label>
                    <label className="sw-field">
                      <span>高(m)</span>
                      <input type="number" step="0.05" min="0.02" value={editHeightM} disabled={busy}
                        onChange={event => setEditHeightM(event.currentTarget.value)} />
                    </label>
                  </div>

                  {editRoles.includes('surface') && (
                    <label className="sw-field">
                      <span>平铺尺寸(m)</span>
                      <input type="number" step="0.1" min="0.1" value={editTileM} disabled={busy}
                        onChange={event => setEditTileM(event.currentTarget.value)} />
                    </label>
                  )}

                  <div className="sw-inspector-actions">
                    {onUpdatePersonalItem && (
                      <button type="button" className="sw-button sw-button-primary" disabled={busy} onClick={() => void savePersonalEdits()}>
                        保存修改
                      </button>
                    )}
                    {onDeletePersonalItem && (
                      confirmDelete ? (
                        <>
                          <button
                            type="button"
                            className="sw-button sw-button-danger"
                            disabled={busy}
                            onClick={() => {
                              const id = selectedEntry.personalItemId
                              if (id) void onDeletePersonalItem(id)
                              setSelectedId(null)
                            }}
                          >
                            确认删除
                          </button>
                          <button type="button" className="sw-button" onClick={() => setConfirmDelete(false)}>取消</button>
                        </>
                      ) : (
                        <button type="button" className="sw-button sw-button-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
                          <Trash2 size={14} aria-hidden="true" /> 删除
                        </button>
                      )
                    )}
                  </div>
                </div>
              )}
            </aside>
          )}
        </div>
      </section>
    </>
  )
}
