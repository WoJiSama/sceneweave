import { Star } from 'lucide-react'
import { useMemo, useState } from 'react'
import { AssetPlaceTagFilters } from './AssetLibraryFilters.js'
import { filterUnifiedAssets } from './asset-catalog.js'
import { describeHouse, FEATURED_HOUSE_IDS, houseCatalogEntry, type House } from './asset-catalog-houses.js'
import type { UnifiedAssetFilter } from './asset-catalog-types.js'
import { houseId } from './catalog-preferences.js'

const filters = { featured: '精选', favorites: '收藏', recent: '最近' }

/** A lightweight axonometric view of the actual stamp, without starting WebGL. */
export function HouseThumbnail({ house }: { house: House }) {
  const { width: w, depth: d, stamp: { room, roof, openings } } = house
  const h = (room.wallHeightMm ?? 2700) / 1000, e = roof.overhangMm / 1000
  const hip = roof.style === 'hip'
  const along = hip ? w >= d : roof.ridgeAxis === 'x'
  const span = (along ? d : w) / 2 + e
  const peak = h + span * Math.tan(roof.pitchDeg * Math.PI / 180)
  const inset = hip ? span : 0
  const scale = Math.min(1, 102 / (10 * (w + 2 * e) + 6 * (d + 2 * e)), 51 / (2.4 * (w / 2 + e) + 4 * (d / 2 + e) + 8 * peak))
  const p = (x: number, y: number, z: number) =>
    `${60 + scale * (10 * (x - w / 2) + 6 * (y - d / 2))},${73 + scale * (2.4 * (x - w / 2) - 4 * (y - d / 2) - 8 * z)}`
  const ridge = (t: number) => along ? p(-e + inset + t * (w + 2 * e - 2 * inset), d / 2, peak)
    : p(w / 2, -e + inset + t * (d + 2 * e - 2 * inset), peak)
  const a = p(-e, -e, h), b = p(w + e, -e, h), c = p(w + e, d + e, h)
  const front = p(0, 0, 0), corner = p(w, 0, 0), back = p(w, d, 0)
  const chimney = roof.chimneyPositionMm
  return <svg className="sw-house-thumb" viewBox="0 -4 120 100" aria-hidden="true" stroke="#392b26" strokeWidth="1.1" strokeLinejoin="round">
    <ellipse cx="62" cy="69" rx="49" ry="19" fill="#031715" opacity=".45" stroke="none" />
    <polygon fill={house.face} points={[front, corner, p(w, 0, h), !hip && !along ? ridge(0) : '', p(0, 0, h)].join(' ')} />
    <polygon fill={house.side} points={[corner, back, p(w, d, h), !hip && along ? ridge(1) : '', p(w, 0, h)].join(' ')} />
    {room.wallStyle === 'timber-cabin' && [0.5, 1, 1.5, 2, 2.5, 3, 3.5].filter(z => z < h).map(z =>
      <polyline key={z} fill="none" opacity=".42" points={[p(0, 0, z), p(w, 0, z), p(w, d, z)].join(' ')} />)}
    {room.wallStyle === 'plaster-timber' && <g stroke="#654131" strokeWidth="2.2">
      {[0, w * .27, w * .73, w].map(x => <polyline key={x} points={p(x, 0, 0) + ' ' + p(x, 0, h)} />)}
      <polyline fill="none" points={[p(0, 0, h - .35), p(w, 0, h - .35), p(w, d, h - .35)].join(' ')} />
    </g>}
    {openings.filter(item => item.edgeIndex < 2).map((item, i) => {
      const at = (offset: number, z: number) => item.edgeIndex ? p(w, offset, z) : p(offset, 0, z)
      const x = item.centerOffsetMm / 1000, half = item.widthMm / 2000, base = item.sillMm / 1000, top = base + item.heightMm / 1000
      return <g key={i}>
        <polygon fill={item.kind === 'door' ? '#73432d' : '#ffda8c'}
          points={[at(x - half, base), at(x + half, base), at(x + half, top), at(x - half, top)].join(' ')} />
        <polyline points={at(x, base) + ' ' + at(x, top)} strokeWidth=".8" />
      </g>
    })}
    <polyline fill="none" points={[front, corner, back].join(' ')} strokeWidth="2.4" />
    {(along || hip) && <polygon fill={house.sun} points={[a, b, ridge(along ? 1 : 0), ridge(0)].join(' ')} />}
    {(!along || hip) && <polygon fill={house.shade} points={[b, c, ridge(1), ridge(along ? 1 : 0)].join(' ')} />}
    {Array.from({ length: 8 }, (_, i) => (i + 1) / 9).map(t =>
      <polyline key={t} stroke="#34241f" opacity=".3" strokeWidth=".8"
        points={ridge(t) + ' ' + (along ? p(-e + t * (w + 2 * e), -e, h) : p(w + e, -e + t * (d + 2 * e), h))} />)}
    <polyline fill="none" stroke="#ffdea0" opacity=".58" points={[a, b, c].join(' ')} />
    {chimney && <g transform={`translate(${p(w / 2 + chimney.x / 1000, d / 2 + chimney.y / 1000, peak - .6)})`}>
      <rect x="-3" y="-12" width="6" height="12" fill={house.side} />
      <rect x="-4" y="-14" width="8" height="3" fill={house.face} />
    </g>}
  </svg>
}

export function HouseCatalogBrowser({ favorites, recent, onFavorites, onChoose, disabled }: {
  favorites: string[]
  recent: string[]
  onFavorites: (values: string[]) => void
  onChoose: (id: string) => void
  disabled: boolean
}) {
  const [filter, setFilter] = useState<keyof typeof filters>('featured')
  const [search, setSearch] = useState('')
  const [place, setPlace] = useState<UnifiedAssetFilter['place']>('all')
  const [tags, setTags] = useState<string[]>([])
  const [limit, setLimit] = useState(8)
  const ids = { featured: FEATURED_HOUSE_IDS, favorites, recent }[filter]
  const houses = useMemo(() => {
    const query = search.normalize('NFKC').trim().replace(/^#/, '')
    const id = houseId(query)
    if (id && filter === 'featured') return [describeHouse(id)]
    return ids.filter(value => !id || value === id).map(describeHouse)
  }, [ids, filter, search])
  const entries = useMemo(() => houses.map(houseCatalogEntry), [houses])
  const query = houseId(search.normalize('NFKC').trim().replace(/^#/, '')) ? '' : search
  const visibleIds = new Set(filterUnifiedAssets(entries, { place, tags, query }).map(entry => entry.buildingId))
  const results = houses.filter(house => visibleIds.has(house.id))

  return <div className="sw-house-browser">
    <input type="search" aria-label="搜索建筑样式" placeholder="搜索木屋、红瓦、烟囱或编号" value={search}
      onChange={event => { setSearch(event.target.value); setLimit(8) }} />
    <AssetPlaceTagFilters entries={entries} place={place} tags={tags}
      onPlace={next => { setPlace(next); setLimit(8) }} onTags={next => { setTags(next); setLimit(8) }} />
    {Boolean(search || tags.length || place !== 'all' || filter !== 'featured') &&
      <button type="button" className="sw-button" onClick={() => {
        setSearch(''); setPlace('all'); setTags([]); setFilter('featured'); setLimit(8)
      }}>清空筛选</button>}
    <div className="sw-segmented" role="group" aria-label="建筑样式">
      {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
        <button key={key} type="button" aria-pressed={key === filter}
          onClick={() => { setFilter(key); setLimit(8) }}>{filters[key]}</button>)}
    </div>
    {!results.length && <p className="sw-muted" role="status">{search.trim() || tags.length || place !== 'all' ? '没有匹配的房型。'
      : filter === 'favorites' ? '点击房型右上角的星标收藏。' : '建造过的房型会显示在这里。'}</p>}
    <div className="sw-house-grid">{results.slice(0, limit).map(house => {
      const saved = favorites.includes(house.id)
      return <div key={house.id} className="sw-house-card">
        <button type="button" disabled={disabled} aria-label={'#' + house.id} aria-description={house.label + ' · ' + house.detail}
          title={house.label + ' · ' + house.detail} onClick={() => onChoose(house.id)}>
          <HouseThumbnail house={house} />
          <strong>{house.label}</strong>
          <span>{house.width} × {house.depth} 米</span>
          <small>#{house.id}</small>
        </button>
        <button type="button" className="sw-icon-button" aria-pressed={saved} aria-label={(saved ? '取消收藏房型 #' : '收藏房型 #') + house.id}
          onClick={() => onFavorites(saved ? favorites.filter(id => id !== house.id) : [house.id, ...favorites])}>
          <Star size={15} aria-hidden="true" fill={saved ? 'currentColor' : 'none'} /></button>
      </div>
    })}</div>
    {limit < results.length && <button type="button" className="sw-button" onClick={() => setLimit(limit + 8)}>更多房型</button>}
  </div>
}
