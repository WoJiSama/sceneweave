import { Star, Tag } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { WeatheringLevel } from '@sceneweave/core'
import { propItemForEntry } from './asset-catalog-facets.js'
import { describeHouse } from './asset-catalog-houses.js'
import type { UnifiedAssetEntry } from './asset-catalog-types.js'
import { CatalogPreview, CatalogSurfacePreview, useVisiblePreview } from './CatalogPreview.js'
import { furnitureSets } from './furniture.js'
import { HouseThumbnail } from './HouseCatalogBrowser.js'
import { getPropCatalogItem } from './prop-catalog.js'

type RequestThumb = (entry: UnifiedAssetEntry) => Promise<string | undefined>

function OpeningPreview({ entry }: { entry: UnifiedAssetEntry }) {
  const style = entry.openingStyle ?? entry.archSlot ?? ''
  const isWindow = entry.openingKind === 'window'
  const arch = style === 'arched' || style === 'archway' || entry.name.includes('拱')
  const barred = style === 'gate' || style === 'iron-bars' || style === 'barred'
  const glazed = isWindow || style === 'glass' || style === 'sliding'
  const shutters = style === 'shuttered' || style.startsWith('shutters')
  const top = isWindow ? 23 : 13
  const base = isWindow ? 69 : 85
  const height = base - top
  const size = entry.sizeMm
  const width = size && size.height ? Math.max(24, Math.min(78, height * size.width / size.height)) : 42
  const left = (100 - width) / 2
  const right = left + width
  const wood = '#b87d4e'
  const fill = style === 'archway' ? '#182624' : glazed ? '#80afba' : wood
  return <svg viewBox="0 0 100 100" aria-hidden="true" strokeLinecap="round" strokeLinejoin="round">
    {shutters && <path d={`M${left - 11} ${top} h11 v${height} h-11 z M${right} ${top} h11 v${height} h-11 z`} fill={wood} stroke="#48362d" strokeWidth="3" />}
    <path d={arch
      ? `M${left} ${base} V${top + width / 2} A${width / 2} ${width / 2} 0 0 1 ${right} ${top + width / 2} V${base}Z`
      : `M${left} ${base} V${top} H${right} V${base}Z`}
    fill={fill} stroke={barred ? '#65737a' : '#573c2e'} strokeWidth="5" />
    {(barred || style === 'mullion') && [.25, .5, .75].map(fraction => <path key={fraction}
      d={`M${left + width * fraction} ${top + 4} V${base - 4}`} stroke={barred ? '#343f44' : '#684b36'} strokeWidth="3" />)}
    {isWindow && !barred && <path d={`M${left} ${top + height * .56} H${right} M50 ${arch ? top + 6 : top} V${base}`} stroke="#684b36" strokeWidth="3" />}
    {!isWindow && style !== 'archway' && <>
      {(style === 'double' || style === 'sliding' || barred) && <path d={`M50 ${top} V${base}`} stroke="#503b2d" strokeWidth="3" />}
      {!glazed && <path d={`M${left + 6} ${top + height * .33} H${right - 6} M${left + 6} ${top + height * .72} H${right - 6}`} stroke="#775139" strokeWidth="4" />}
      {!barred && <circle cx={style === 'double' ? 55 : right - 8} cy={top + height * .55} r="2.5" fill="#e8c485" />}
      {style === 'double' && <circle cx="45" cy={top + height * .55} r="2.5" fill="#e8c485" />}
    </>}
  </svg>
}

function ArchitecturePreview({ slot }: { slot: string }) {
  return <svg viewBox="0 0 100 100" aria-hidden="true" stroke="#573c2e" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
    {slot === 'chimney' && <g fill="#b87959"><path d="M35 24h30v59H35z M29 18h42v12H29z" /><path d="M35 45h30M35 61h30M48 30v15m9 0v16m-11 0v21" fill="none" /></g>}
    {slot === 'dormer' && <g fill="#b88e69"><path d="M20 73V43L50 20l30 23v30Z" /><path d="M13 48 50 18l37 30" fill="none" stroke="#d9a06c" strokeWidth="7" /><path d="M40 46h20v27H40Z" fill="#7aabba" /></g>}
    {slot === 'balcony' && <g fill="#b08353"><path d="M13 67h74v13H13z" /><path d="M17 44h66 M20 44v23m15-23v23m15-23v23m15-23v23m15-23v23" fill="none" /></g>}
    {slot === 'vine' && <g stroke="#466747" fill="#82a55f"><path d="M42 81Q59 70 46 51T50 19" fill="none" /><path d="M49 62Q65 47 75 58Q72 74 49 68M46 53Q27 54 24 37Q36 30 46 48M48 35Q49 16 67 13Q72 29 48 35" /></g>}
    {slot === 'corbel' && <path fill="#b89a79" d="M25 21h50v13H60v17H49v17H36v16H25Z" />}
    {slot !== 'chimney' && slot !== 'dormer' && slot !== 'balcony' && slot !== 'vine' && slot !== 'corbel' &&
      <path fill="#c3935e" d="M10 54 50 24l40 30-8 10-26-19v31H44V45L18 64Z" />}
  </svg>
}

function AssetPreviewFallback({ entry, packId, weatheringLevel }: {
  entry: UnifiedAssetEntry; packId?: string; weatheringLevel?: WeatheringLevel
}) {
  if (entry.buildingId) return <HouseThumbnail house={describeHouse(entry.buildingId)} />
  if (entry.furnitureSetIndex !== undefined) {
    return <CatalogPreview item={furnitureSets[entry.furnitureSetIndex]} packId={packId} weatheringLevel={weatheringLevel} />
  }
  if (entry.openingKind) return <OpeningPreview entry={entry} />
  if (entry.fallbackMaterial || entry.roles.includes('surface')) {
    return <CatalogSurfacePreview material={entry.fallbackMaterial ?? 'stone-floor'} packId={entry.packId ?? packId} />
  }
  if (entry.archSlot) return <ArchitecturePreview slot={entry.archSlot} />
  const prop = propItemForEntry(entry, packId)
  if (entry.tokenId || (entry.roles.includes('token') && !entry.propCategory)) {
    const color = [...entry.id].reduce((sum, char) => sum * 31 + char.charCodeAt(0) | 0, 0)
    return <svg viewBox="0 0 100 100" aria-hidden="true">
      <ellipse cx="50" cy="69" rx="36" ry="17" fill="#544c3f" stroke="#25241f" strokeWidth="3" />
      <path d="M25 65q1-27 25-27t25 27l-13 6H38Z" fill={`hsl(${((color % 360) + 360) % 360} 38% 58%)`} stroke="#3a312a" strokeWidth="3" />
      <circle cx="50" cy="36" r="13" fill="#c69c7f" stroke="#3a312a" strokeWidth="3" />
    </svg>
  }
  return <CatalogPreview item={prop ?? getPropCatalogItem('generic')!} entry={entry} packId={packId} weatheringLevel={weatheringLevel} />
}

export function AssetLibraryPreview({ entry, onRequestThumb, packId, weatheringLevel }: {
  entry: UnifiedAssetEntry
  onRequestThumb?: RequestThumb
  packId?: string
  weatheringLevel?: WeatheringLevel
}) {
  const { ref, visible } = useVisiblePreview<HTMLSpanElement>()
  const [baked, setBaked] = useState<{ key?: string; url: string }>()
  const [failed, setFailed] = useState<string[]>([])
  const [ready, setReady] = useState<string>()
  const direct = entry.thumbnailUrl && !failed.includes(entry.thumbnailUrl) ? entry.thumbnailUrl : undefined
  const projected = baked?.key === entry.thumbCacheKey ? baked?.url : undefined
  const thumb = direct ?? (projected && !failed.includes(projected) ? projected : undefined)

  useEffect(() => {
    if (!visible || direct || projected || !onRequestThumb || !entry.bakeModelUrl) return
    let active = true
    void onRequestThumb(entry).then(url => {
      if (active && url) setBaked({ key: entry.thumbCacheKey, url })
    }).catch(() => {})
    return () => { active = false }
  }, [direct, entry, projected, onRequestThumb, visible])

  return <span ref={ref} className="sw-lib-preview-art" aria-hidden="true">
    {visible && (!thumb || thumb !== ready) && <AssetPreviewFallback entry={entry} packId={packId} weatheringLevel={weatheringLevel} />}
    {visible && thumb && <img key={thumb} src={thumb} alt="" loading="lazy" decoding="async"
      data-ready={ready === thumb} onLoad={() => setReady(thumb)} onError={() => setFailed(previous => [...previous, thumb])} />}
  </span>
}

export function AssetLibraryCard({
  entry, active, favorite, onSelect, onToggleFavorite, onEditPersonal, onRequestThumb, packId, weatheringLevel,
}: {
  entry: UnifiedAssetEntry
  active: boolean
  favorite: boolean
  onSelect: () => void
  onToggleFavorite?: () => void
  onEditPersonal?: () => void
  onRequestThumb?: RequestThumb
  packId?: string
  weatheringLevel?: WeatheringLevel
}) {
  return <div className="sw-lib-card" data-active={active}>
    <button type="button" className="sw-lib-card-main" title={entry.name} aria-pressed={active} onClick={onSelect}>
      <span className="sw-lib-card-thumb">
        <AssetLibraryPreview entry={entry} onRequestThumb={onRequestThumb} packId={packId} weatheringLevel={weatheringLevel} />
        <span className="sw-lib-card-badge" data-source={entry.source}>{entry.sourceLabel}</span>
      </span>
      <span className="sw-lib-card-name">{entry.name}</span>
    </button>
    {(onEditPersonal || onToggleFavorite) && <div className="sw-lib-card-tools">
      {onEditPersonal && entry.source === 'personal' && <button type="button" className="sw-lib-card-icon-btn"
        aria-label={`编辑「${entry.name}」标签与用途`} title="编辑标签与用途" onClick={onEditPersonal}>
        <Tag size={12} aria-hidden="true" />
      </button>}
      {onToggleFavorite && <button type="button" className="sw-lib-card-icon-btn"
        aria-label={favorite ? '取消收藏' : '收藏'} aria-pressed={favorite} onClick={onToggleFavorite}>
        <Star size={12} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>}
    </div>}
  </div>
}
