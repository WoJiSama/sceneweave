import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, House, Trees, Wheat } from 'lucide-react'
import {
  filterWorldForAudience, isLayerLocked, pointInPolygonMm, sameJsonValue,
  type DistrictEdit, type DistrictV2, type TerrainAreaV2, type WorldDocumentV2, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { districtBounds, resizeDistrict } from '@sceneweave/generators'
import { visibleLayerView2D } from '@sceneweave/render-canvas2d'
import { createDistrictLibrary, type MapLinkV2, type StreetPatternRecord } from '@sceneweave/storage'
import { MapPreview } from './MapPreview.js'
import StreetPatternEditor from './StreetPatternEditor.js'
import { streetRecord } from './street-capture.js'
import { StudioDialog } from './StudioModals.js'
import './district.css'

const labels: Record<DistrictV2['kind'], string> = {
  meadow: '草地', forest: '森林', village: '住宅区', water: '河流或水域', farmland: '农田', plateau: '悬崖高台',
}
const choices = { meadow: Wheat, forest: Trees, village: House }
const sides = { both: '道路两侧', left: '绘制方向左侧', right: '绘制方向右侧' }
const library = createDistrictLibrary()

interface Props {
  doc: WorldDocumentV2
  view: WorldViewV2
  store: WorldStore
  links: readonly MapLinkV2[]
  initialPatternMode?: 'make' | 'switch'
  areaId?: string
  roadId?: string
  onClose: () => void
  onApply: (area: TerrainAreaV2, village: boolean) => void
  onInspect: (kind: 'prop' | 'room', id: string) => void
}

export default function DistrictDialog(props: Props) {
  const { doc, view, areaId, roadId, onClose } = props
  const owners = doc.districts?.filter(d => d.floorId === view.floor.id)
  const yards = new Set(owners?.flatMap(d => d.members.filter(m => m.kind === 'yard').map(m => m.entityId)))
  const areas = view.terrainAreas.filter(a => a.kind === 'ground' && !yards.has(a.id) && !isLayerLocked(doc, a.layerId)
    && !doc.layers?.some(layer => layer.id === a.layerId && layer.assemblyId))
  const [making, setMaking] = useState(props.initialPatternMode === 'make')
  const [selected, setSelected] = useState(areaId ?? (roadId && owners?.find(d => d.roadId === roadId)?.areaId)
    ?? owners?.at(-1)?.areaId)
  const area = areas.find(a => a.id === selected) ?? areas.at(-1)
  return <StudioDialog className="sw-district" title={making ? '制作地区样板' : '地区'} onClose={making ? () => setMaking(false) : onClose}>
    {area ? <>
      {!making && <label className="sw-field"><span>地块</span>
        <select value={area.id} onChange={e => setSelected(e.currentTarget.value)}>
          {areas.map((a, i) => {
            const shape = districtBounds(a.polygonMm)
            const owner = owners?.find(d => d.areaId === a.id)
            return <option key={a.id} value={a.id}>{owner ? labels[owner.kind] : '地面'} {i + 1} · {shape.width / 1000} × {shape.height / 1000} 米</option>
          })}
        </select>
      </label>}
      <DistrictEditor key={area.id} {...props} area={area} making={making} setMaking={setMaking} />
    </> : <p>请先用「地形」画一块地面，或解锁地面所在图层。</p>}
  </StudioDialog>
}

function DistrictEditor({ area, doc, view, store, links, roadId, initialPatternMode, onClose, onApply, onInspect, making, setMaking }: Props & {
  area: TerrainAreaV2; making: boolean; setMaking: (value: boolean) => void
}) {
  const district = doc.districts?.find(d => d.areaId === area.id)
  const roads = view.paths.filter(p => p.kind === 'road' && !isLayerLocked(doc, p.layerId) &&
    (area.visibility !== 'public' || p.visibility === 'public'))
  const initial = districtBounds(area.polygonMm)
  const [kind, setKind] = useState<DistrictV2['kind']>(roadId || initialPatternMode ? 'village' : district?.kind ?? 'meadow')
  const [side, setSide] = useState<DistrictV2['side']>(district?.side ?? 'both')
  const [road, setRoad] = useState(roadId ?? district?.roadId ?? roads.at(-1)?.id ?? '')
  const [width, setWidth] = useState(String(initial.width / 1000))
  const [height, setHeight] = useState(String(initial.height / 1000))
  const [density, setDensity] = useState(district?.density ?? 75)
  const [seed, setSeed] = useState(String(district?.seed ?? 19))
  const [extend, setExtend] = useState(true)
  const [failure, setFailure] = useState('')
  const [selection, select] = useState('')
  const [shelf, setShelf] = useState<StreetPatternRecord[]>([])
  const [patternId, setPatternId] = useState(district?.pattern?.id ?? '')
  const [original, setOriginal] = useState<{ id: string; source: DistrictEdit['sourceStreet'] }>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    library.list().then(items => { if (active) setShelf(items) }, () => {
      if (active) setFailure('无法打开本机样板库。已放入地图的样板仍可继续使用。')
    })
    return () => { active = false }
  }, [])
  const embedded = district?.pattern
  const isStored = shelf.some(item => item.pattern.id === patternId)
  const record = shelf.find(item => item.pattern.id === patternId)
  const pattern = kind === 'village' ? (embedded?.id === patternId ? embedded : record?.pattern) : undefined
  const patternAssets = pattern === embedded ? undefined : record?.assets
  const sourceStreet = original?.id === pattern?.id && original?.source?.roadId === road ? original?.source : undefined
  function choosePattern(id: string) {
    setPatternId(id)
    setDensity(id === embedded?.id ? district!.density : id ? 0 : 75)
    setFailure('')
    setNotice('')
    select('')
  }
  async function storePattern(entry: StreetPatternRecord) {
    const saved = await library.save(entry)
    setShelf(items => [...items, saved])
    setNotice('已存入本机样板库，其他地图也可使用。')
  }
  async function toggleStored() {
    if (!pattern) return
    setFailure('')
    try {
      if (!isStored) return await storePattern(streetRecord(pattern, doc))
      await library.remove(patternId)
      setShelf(items => items.filter(item => item.pattern.id !== patternId))
      if (embedded?.id !== patternId) choosePattern(embedded?.id ?? '')
      setNotice('已从本机样板库移除，地图内的内容保留。')
    } catch { setFailure('无法更新本机样板库。') }
  }
  const widthMm = Math.round(Number(width) * 1000), heightMm = Math.round(Number(height) * 1000)
  const resized = widthMm !== initial.width || heightMm !== initial.height
  const draft = useMemo(() => {
    try {
      if (widthMm <= 0 || heightMm <= 0 || !seed.trim()) throw new Error('请填写有效的尺寸和种子。')
      const polygonMm = resizeDistrict(area.polygonMm, { ...districtBounds(area.polygonMm), width: widthMm, height: heightMm })
      const edit: DistrictEdit = { areaId: area.id, seed: Number(seed), density, kind, side, polygonMm, pattern, patternAssets, sourceStreet,
        roadId: kind === 'village' && road || undefined, extendRoad: resized && extend,
        ...(kind === 'water' && { waterForm: district?.waterForm }),
        ...(kind === 'plateau' && { plateauHeightMm: district?.plateauHeightMm }),
      }
      // Show the actual edited map until the author changes a setting.
      const unchanged = district && !resized && kind === district.kind && side === district.side &&
        Number(seed) === district.seed && density === district.density && edit.roadId === district.roadId && pattern === embedded
      const preview = unchanged ? doc : store.previewDistrict(edit)
      const active = preview.districts!.find(d => d.areaId === area.id)!
      const projected = visibleLayerView2D(filterWorldForAudience(preview, 'gm', area.floorId))
      const members = new Set(active.members.filter(m => !m.slot.startsWith('manual:')).map(m => m.entityId))
      const homes = projected.rooms.filter(r => members.has(r.id))
      const plants = projected.props.filter(p => members.has(p.id))
      const trees = plants.filter(p => p.layer === 'canopy')
      return { preview, edit, active, projected, homes, trees, plants, changed: !sameJsonValue(preview, doc) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '请调整地块参数。' }
    }
  }, [area, district, store, doc, widthMm, heightMm, density, kind, side, seed, road, extend, resized,
    pattern, patternAssets, sourceStreet, embedded])
  const pending = draft.preview ? draft : null
  const saved = new Set(district?.members.map(m => m.entityId))
  const homes = pending?.homes ?? []
  const trees = pending?.trees ?? []
  const chosen = [...homes, ...trees].find(item => item.id === selection) ?? homes[0] ?? trees[0]
  const current = chosen && saved.has(chosen.id)
  const linked = new Map(links.flatMap(l => l.source.kind === 'door' && l.source.mapId === doc.id ? [[l.source.openingId, l.name] as const] : []))
  const linkedRooms = new Map<string, string>()
  for (const w of view.walls) for (const door of w.openings) {
    const name = linked.get(door.id)
    if (name) for (const id of w.roomIds) linkedRooms.set(id, name)
  }
  if (making) return <StreetPatternEditor doc={doc} floorId={area.floorId} initial={initial}
    roads={roads.filter(p => p.visibility === 'public')} roadId={road}
    onBack={() => setMaking(false)} onSave={async (entry, source) => {
      await storePattern(entry)
      setKind('village')
      setPatternId(entry.pattern.id)
      setOriginal({ id: entry.pattern.id, source })
      setRoad(source.roadId)
      setDensity(0)
      setSide('both')
      setMaking(false)
      setFailure('')
      select('')
    }} />
  return <>
    <div className="sw-district-types" role="group" aria-label="地区用途">
      {(Object.keys(choices) as (keyof typeof choices)[]).map(key => {
        const Icon = choices[key]
        return <button type="button" key={key} aria-pressed={key === kind} onClick={() => { setKind(key); setFailure('') }}>
          <Icon size={17} aria-hidden="true" />{labels[key]}</button>
      })}
    </div>
    <div className="sw-district-fields">
      <label>宽度（米）<input type="number" min="0.001" step="0.001" value={width} onChange={e => setWidth(e.currentTarget.value)} /></label>
      <label>纵深（米）<input type="number" min="0.001" step="0.001" value={height} onChange={e => setHeight(e.currentTarget.value)} /></label>
      <button type="button" className="sw-button" onClick={() => setWidth(String(initial.width * 3 / 1000))}>向右扩至 3 倍</button>
      <label className="sw-district-slider">植被密度 {density}%<input type="range" min="0" max="100" value={density}
        onChange={e => setDensity(e.currentTarget.valueAsNumber)} /></label>
      <label>种子<input type="number" step="1" value={seed} onChange={e => setSeed(e.currentTarget.value)} /></label>
    </div>
    {kind === 'village' && <div className="sw-district-road">
      <label>地区样板<select aria-label="地区样板" value={patternId} onChange={e => choosePattern(e.currentTarget.value)}>
        <option value="">默认住宅</option>
        {embedded && <option value={embedded.id}>{embedded.name} · 本图</option>}
        {shelf.filter(item => item.pattern.id !== embedded?.id).map(({ pattern: p }) =>
          <option key={p.id} value={p.id}>{p.name} · {p.lengthMm / 1000} 米</option>)}
      </select></label>
      <button type="button" className="sw-button" onClick={() => setMaking(true)}>制作地区样板</button>
      <label>沿路建房<select value={road} onChange={e => setRoad(e.currentTarget.value)}>
        <option value="">自动铺设主街</option>
        {roads.map((r, i) => <option key={r.id} value={r.id}>道路 {i + 1} · 宽 {r.widthMm / 1000} 米</option>)}
      </select></label>
      <label>建房位置<select value={side} onChange={e => setSide(e.currentTarget.value as DistrictV2['side'])}>
        {Object.entries(sides).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select></label>
      {road && <label className="sw-check"><input type="checkbox" checked={extend} onChange={e => setExtend(e.currentTarget.checked)} />扩区时延长道路</label>}
      {pattern && <div className="sw-street-library">
        <span>{pattern.lengthMm / 1000} 米一段 · {pattern.lampSpacingMm ? '灯距 ' + pattern.lampSpacingMm / 1000 + ' 米' : '不加路灯'}</span>
        <button type="button" className="sw-button" onClick={() => void toggleStored()}>{isStored ? '移出样板库' : '存入样板库'}</button>
      </div>}
      {notice && <span className="sw-street-notice" role="status">{notice}</span>}
    </div>}
    {pending && <div className="sw-district-preview">
      <MapPreview label="地区预览" view={pending.projected} gridVisible={false} fit={districtBounds(pending.edit.polygonMm!)}
        overlay={({ ctx, worldToScreen, zoomPxPerM }) => {
          ctx.save()
          ctx.font = 'bold 12px system-ui'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          for (const home of homes) {
            const linked = linkedRooms.has(home.id)
            if (!linked && (home.purpose === 'district-exterior' || zoomPxPerM < 5)) continue
            const point = worldToScreen(centerOf(home.polygonMm))
            ctx.fillStyle = linked ? '#345064' : '#6d3e23'
            ctx.beginPath()
            ctx.roundRect(point.x - 16, point.y - 30, 32, 18, 5)
            ctx.fill()
            ctx.fillStyle = '#fff5d7'
            ctx.fillText(linked ? '关联' : '原地', point.x, point.y - 21)
          }
          ctx.restore()
        }}
        marker={chosen && ('positionMm' in chosen ? chosen.positionMm : centerOf(chosen.polygonMm))}
        onGesture={(_, p, phase) => {
          if (phase !== 'end') return
          const item = homes.find(r => pointInPolygonMm(p, r.polygonMm)) ??
            trees.find(t => Math.hypot(t.positionMm.x - p.x, t.positionMm.y - p.y) < 1800)
          if (item) select(item.id)
        }} />
      <div role="status" className="sw-district-count">{homes.length} 户 · {trees.length} 棵树 · {pattern
        ? pending.active.members.filter(m => m.kind === 'yard' && m.entityId).length + ' 个庭院 · ' +
          pending.plants.filter(p => p.volumeKind === 'lamp').length + ' 盏路灯'
        : pending.plants.length - trees.length + ' 簇草木'}
        {district && <span>精修保留 {pending.active.members.filter(m => m.pinned || (m.entityId && linkedRooms.has(m.entityId))).length} · 手动清除 {pending.active.members.filter(m => !m.entityId).length}</span>}
      </div>
      {chosen && <div className="sw-district-pick">
        <select aria-label="地区内的房屋和树木" value={chosen.id} onChange={e => select(e.currentTarget.value)}>
          {homes.map((r, i) => <option key={r.id} value={r.id}>{i + 1} 号 · {linkedRooms.get(r.id) ?? r.name} · {linkedRooms.has(r.id) ? '关联地图' : r.purpose === 'district-exterior' ? '仅外观' : '原地编辑'}</option>)}
          {trees.map((t, i) => <option key={t.id} value={t.id}>树 {i + 1} · {t.name}</option>)}
        </select>
        <button type="button" className="sw-button" disabled={!current || pending.changed} onClick={() =>
          onInspect('positionMm' in chosen ? 'prop' : 'room', chosen.id)}>定位编辑 <ArrowRight size={14} /></button>
      </div>}
    </div>}
    <p className="sw-muted">{pending?.changed ? '应用后，拖动地块边界即可继续扩建。已编辑的内容会保留，手动删除的树木和住宅不会补回。'
      : '点选预览中的房屋或树木，再选「定位编辑」。解除自动填充后，保留现有内容，边界变化不再触发填充。'}</p>
    {(failure || draft.error) && <p className="sw-error-banner" role="alert">{failure || draft.error}</p>}
    {kind === 'village' && pending && !homes.length && <p role="status">没有能容纳住宅的临街空地。可增加纵深或改选道路。</p>}
    <div className="sw-modal-actions">
      {district && <button type="button" className="sw-button" onClick={() => {
        if (store.freezeDistrict(area.id)) onClose()
        else setFailure(store.getLastError() ?? '解除自动填充失败，请检查图层锁定状态。')
      }}>解除自动填充</button>}
      <button type="button" className="sw-button" onClick={onClose}>取消</button>
      <button type="button" className="sw-button sw-button-primary" disabled={!pending?.changed} onClick={() => {
        if (!pending || !store.updateDistrict(pending.edit, doc)) setFailure(store.getLastError() ?? '地图已变化或无法放置，请重新预览。')
        else onApply(area, kind === 'village')
      }}>{district ? '应用地区调整' : '创建地区'}</button>
    </div>
  </>
}

function centerOf(polygon: { x: number; y: number }[]) {
  const b = districtBounds(polygon)
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
