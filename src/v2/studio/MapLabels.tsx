import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MapPin, Search, X } from 'lucide-react'
import {
  collectMapLabels, filterWorldForAudience, planStreetNumbers, sameJsonValue,
  type MapLabelEntry, type MapLabelMode, type MapLabelV2, type PathV2, type RoomV2,
  type StreetAddressV2, type TerrainAreaV2, type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import './map-labels.css'

const modes = { auto: '自动', full: '完整门牌', none: '无字' } as const

export function MapLabelMenu({ view, mode, onMode, onLocate }: {
  view: WorldViewV2
  mode: MapLabelMode
  onMode: (mode: MapLabelMode) => void
  onLocate: (item: MapLabelEntry) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const anchor = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const labels = useMemo(() => {
    if (!open || mode === 'none') return []
    const needle = query.trim().normalize('NFKC').toLowerCase()
    return collectMapLabels(view).filter(item => (item.name + ' ' + item.address).normalize('NFKC').toLowerCase().includes(needle))
      .sort((a, b) => Number(b.landmark) - Number(a.landmark) || Number(!!b.name) - Number(!!a.name))
  }, [view, query, open, mode])
  useLayoutEffect(() => {
    const list = panel.current
    if (!open || !list) return
    const position = () => {
      const rect = anchor.current!.getBoundingClientRect()
      list.style.left = Math.max(10, Math.min(window.innerWidth - 310, rect.left)) + 'px'
      list.style.bottom = Math.min(window.innerHeight / 2 - 10, window.innerHeight - rect.top + 8) + 'px'
    }
    list.showPopover()
    position()
    const close = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', escape)
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('resize', position)
    }
  }, [open])
  return <div ref={anchor} className="sw-map-labels">
    <button type="button" aria-expanded={open} title="标注密度与地点搜索" onClick={() => setOpen(!open)}>
      <MapPin size={13} />标注 · {modes[mode]}
    </button>
    {open && <section ref={panel} popover="manual" className="sw-place-list" aria-label="地图标注">
      <header><strong>地图标注</strong>
        <button type="button" aria-label="收起标注" onClick={() => setOpen(false)}><X size={15} /></button>
      </header>
      <div className="sw-segmented" role="group" aria-label="标注密度">
        {(Object.keys(modes) as MapLabelMode[]).map(key => <button key={key} type="button"
          aria-pressed={mode === key} onClick={() => onMode(key)}>{modes[key]}</button>)}
      </div>
      {mode !== 'none' && <>
        <label><Search size={14} /><input type="search" aria-label="搜索地点" placeholder="搜招牌、街名或门牌"
          value={query} onChange={e => setQuery(e.currentTarget.value)} /></label>
        <div className="sw-place-results">
          {labels.map(item => <button key={item.kind + item.id} type="button" onClick={() => { onLocate(item); setOpen(false) }}>
            <span>{item.name || item.address}</span>
            {item.name && item.address && <small>{item.address}</small>}
          </button>)}
          {!labels.length && <p className="sw-muted">{query ? '没有匹配的地点' : view.audience === 'gm'
            ? '选择房屋、道路或水域，在属性里填写公开标注。' : '本层暂无公开标注'}</p>}
        </div>
      </>}
    </section>}
  </div>
}

type Place = RoomV2 | PathV2 | TerrainAreaV2

export function MapLabelEditor({ entity, doc, locked, onSave, onAssign }: {
  entity: Place
  doc: WorldDocumentV2
  locked: boolean
  onSave: (label?: MapLabelV2, address?: StreetAddressV2) => void
  onAssign: (changes: ReturnType<typeof planStreetNumbers>) => void
}) {
  const room = 'purpose' in entity ? entity : undefined
  const road = 'kind' in entity && entity.kind === 'road'
  const [name, setName] = useState(entity.mapLabel?.name ?? '')
  const [landmark, setLandmark] = useState(!!entity.mapLabel?.landmark)
  const [streetId, setStreet] = useState(room?.address?.streetId ?? '')
  const [number, setNumber] = useState(room?.address?.number ?? '')
  const [preview, setPreview] = useState(false)
  const streets = doc.paths.filter(path => path.floorId === entity.floorId && path.kind === 'road'
    && (path.mapLabel || path.id === room?.address?.streetId))
  const label = name.trim() ? { name: name.trim(), ...(landmark && { landmark: true }),
    ...(entity.mapLabel?.offsetMm && { offsetMm: entity.mapLabel.offsetMm }) } : undefined
  const address = streetId && number.trim() ? { streetId, number: number.trim() } : undefined
  const conflict = address && doc.rooms.some(r => r.id !== entity.id && r.address?.streetId === address.streetId
    && r.address.number === address.number && r.visibility === entity.visibility)
  const dirty = !sameJsonValue(entity.mapLabel, label) || !sameJsonValue(room?.address, address)
  const changes = useMemo(() => preview && road
    ? planStreetNumbers(filterWorldForAudience(doc, 'player', entity.floorId), entity.id) : [],
  [doc, entity.floorId, entity.id, preview, road])
  const title = room ? '公开招牌' : road ? '公开街名' : '公开地名'
  return <form className="sw-map-sign" aria-label="公开标注" onSubmit={event => {
    event.preventDefault()
    if (dirty && !locked && !conflict && (!streetId || address)) onSave(label, address)
  }}>
    <fieldset disabled={locked}>
      <label>{title}
        <input maxLength={48} placeholder={room ? '可只填门牌' : '在地图上显示的名称'} value={name}
          onChange={event => setName(event.currentTarget.value)} /></label>
      {room && !!streets.length && <div className="sw-map-address">
        <label>所属街道
          <select value={streetId} onChange={e => setStreet(e.currentTarget.value)}>
            <option value="">无门牌</option>
            {streets.map(path => <option key={path.id} value={path.id}>{path.mapLabel?.name || '未命名街道'}{path.visibility === 'gm' ? ' · 私密' : ''}</option>)}
          </select>
        </label>
        <label>门牌号<input maxLength={12} disabled={!streetId} required={!!streetId} value={streetId ? number : ''}
          onChange={e => setNumber(e.currentTarget.value)} /></label>
      </div>}
      {conflict && <span role="alert">这条街已有同号住户，请更换门牌号。</span>}
      {entity.visibility === 'gm' && <span>当前对象仅主持人可见，玩家看不到此标注。</span>}
      {room && !streets.length && <span>先选中道路填写街名，即可给这户分配门牌。</span>}
      <div className="sw-sign-actions">
        <label><input type="checkbox" checked={landmark} disabled={!name.trim()}
          onChange={e => setLandmark(e.currentTarget.checked)} />地标优先</label>
        <button type="submit" className="sw-button sw-button-primary" disabled={!dirty || conflict || (!!streetId && !address)}>保存标注</button>
      </div>
      {road && entity.mapLabel && !dirty && entity.visibility === 'public' && <>
        <button type="button" className="sw-button" aria-expanded={preview} onClick={() => setPreview(!preview)}>
          {preview ? '收起门牌预览' : '预览沿街门牌'}
        </button>
        {preview && (changes.length ? <>
          <div className="sw-address-preview">{changes.map(item => <span key={item.roomId}>
            {doc.rooms.find(r => r.id === item.roomId)?.name} → {name}-{item.address.number}
          </span>)}</div>
          <button type="button" className="sw-button" onClick={() => { onAssign(changes); setPreview(false) }}>为 {changes.length} 户补齐门牌</button>
        </> : <span>未找到需要编号的公开临街入口。已有门牌会保留。</span>)}
      </>}
    </fieldset>
  </form>
}
