import { useEffect, useState, type ReactNode } from 'react'
import { filterWorldForAudience, type BoundsMm, type PointMm, type WorldStore, type WorldViewV2 } from '@sceneweave/core'
import type { MapLinkV2 } from '@sceneweave/storage'
import { clampPoint, MapPreview } from './MapPreview.js'
import { MapRegions } from './MapRegions.js'
import { StudioDialog } from './StudioModals.js'
import type { StudioAtlasProps } from './studio-types.js'

const center = (b: BoundsMm) => ({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) })

interface Props { atlas: StudioAtlasProps; view: WorldViewV2; doorId?: string; onClose: () => void }
interface DialogProps extends Props {
  store: WorldStore
  onFocus: (bounds: BoundsMm) => void
  onShare: (bounds: BoundsMm) => void
  assemblyPanel?: ReactNode
}

export default function MapLinkDialog({ atlas, view, doorId, onClose, store, onFocus, onShare, assemblyPanel }: DialogProps) {
  const [panel, setPanel] = useState<'links' | 'regions' | 'buildings'>('links')
  const [editing, setEditing] = useState<MapLinkV2 | 'new' | null>(doorId ? 'new' : null)
  const maps = atlas.maps.filter(item => item.id !== view.sourceId && item.packId !== 'miniatures')
  const [mapId, setMapId] = useState(maps[0]?.id ?? '')
  const links = atlas.links.filter(link => link.source.mapId === view.sourceId && link.source.floorId === view.floor.id
    || link.bidirectional && link.target?.mapId === view.sourceId && link.target?.floorId === view.floor.id)
  return <StudioDialog title="地图与入口" onClose={onClose}>
    <div className="sw-map-settings">
      {atlas.error && <p role="alert" className="sw-error-banner">{atlas.error}</p>}
      <div className="sw-segmented" role="group" aria-label="地图管理">
        <button type="button" aria-pressed={panel === 'links'} onClick={() => setPanel('links')}>跨图入口</button>
        {assemblyPanel && <button type="button" aria-pressed={panel === 'buildings'} disabled={atlas.busy}
          onClick={() => setPanel('buildings')}>建筑拼装</button>}
        <button type="button" aria-pressed={panel === 'regions'} disabled={atlas.busy} onClick={() => setPanel('regions')}>地图区域</button>
      </div>
      {panel === 'buildings' ? assemblyPanel : panel === 'regions' ?
        <MapRegions store={store} view={view} onFocus={onFocus} onShare={onShare} /> : <>
      {atlas.onExportScope && <button type="button" className="sw-button" disabled={atlas.busy} onClick={() => {
        onClose()
        atlas.onExportScope!({ kind: 'floor', mapId: view.sourceId, floorId: view.floor.id })
      }}>单独打包当前楼层</button>}
      {maps.length > 0 && <div className="sw-measure-fields">
        <label className="sw-field"><span>切换地图</span>
          <select value={mapId} onChange={event => setMapId(event.currentTarget.value)}>
            {maps.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="sw-button" disabled={atlas.busy} onClick={() => atlas.onOpenMap(mapId)}>打开地图</button>
      </div>}
      <fieldset disabled={atlas.busy}>
        <legend>本层入口 · {view.floor.name}</legend>
        {!links.length && <p>尚未设置入口。选中地图上的门，或在预览中指定入口位置。</p>}
        {links.map(link => {
          const outgoing = link.source.mapId === view.sourceId
          const destination = outgoing ? link.target : link.source
          const target = maps.find(item => item.id === destination?.mapId)
          const floor = target?.floors.find(item => item.id === destination?.floorId)
          return <div className="sw-modal-actions" key={link.id}>
            <span>{link.name} · {link.visibility === 'gm' ? '主持人' : '公开'}</span>
            <button type="button" className="sw-button" disabled={!target || !floor} onClick={() => atlas.onFollowLink(link.id)}>
              {target && floor ? `${outgoing ? '前往' : '返回'} ${target.name} · ${floor.name}` : '待关联'}
            </button>
            {outgoing && <button type="button" className="sw-button" onClick={() => setEditing(link)}>编辑入口</button>}
            <button type="button" className="sw-button" onClick={() => {
              if (window.confirm(`移除「${link.name}」的关联？地图及门窗会保留。`)) {
                atlas.onDeleteLink(link.id)
                setEditing(null)
              }
            }}>移除关联</button>
          </div>
        })}
      </fieldset>
      {maps.length === 0 ? <p>从首页再创建或导入一张地图后，就能设置往返入口。</p>
        : editing ? <LinkForm key={editing === 'new' ? 'new' : editing.id} existing={editing === 'new' ? undefined : editing}
          view={view} atlas={atlas} doorId={doorId} initialMapId={mapId} onClose={() => setEditing(null)} />
        : <button type="button" className="sw-button sw-button-primary" onClick={() => setEditing('new')}>新建跨图入口</button>}
      </>}
    </div>
  </StudioDialog>
}

function LinkForm({ view, atlas, existing, doorId, initialMapId, onClose }: Props & { existing?: MapLinkV2; initialMapId: string }) {
  const maps = atlas.maps.filter(item => item.id !== view.sourceId && item.packId !== 'miniatures')
  const [name, setName] = useState(existing?.name ?? '新入口')
  const [door, setDoor] = useState(existing ? existing.source.kind === 'door' ? existing.source.openingId : '' : doorId ?? '')
  const [start, setStart] = useState(existing?.source.kind === 'point' ? existing.source.pointMm : center(view.boundsMm))
  const [mapId, setMapId] = useState(existing?.target?.mapId ?? initialMapId)
  const [floorId, setFloorId] = useState(existing?.target?.floorId)
  const [point, setPoint] = useState<PointMm | undefined>(existing?.target?.pointMm)
  const [back, setBack] = useState(existing?.bidirectional ?? true)
  const [shared, setShared] = useState(existing?.visibility === 'public')
  const [scene, setScene] = useState<WorldViewV2>()
  const [error, setError] = useState('')
  const map = maps.find(item => item.id === mapId) ?? maps[0]
  const floor = map.floors.find(item => item.id === floorId) ?? map.floors[0]
  const target = scene?.sourceId === map.id && scene.floor.id === floor.id ? scene : null
  const destination = point ?? center(target?.boundsMm ?? floor.boundsMm)
  const doors = view.walls.flatMap(wall => wall.openings.filter(opening => opening.kind === 'door'))
  const preview = atlas.onPreviewMap
  useEffect(() => {
    let active = true
    if (preview) void preview(map.id).then(doc => {
      if (active && doc) setScene(filterWorldForAudience(doc, 'gm', floor.id))
    }).catch(() => { if (active) setError('无法读取目标地图。') })
    return () => { active = false }
  }, [preview, map.id, floor.id])

  return <form className="sw-map-settings" onSubmit={event => {
    event.preventDefault()
    if (!name.trim() || !target || atlas.busy) return
    const source = { mapId: view.sourceId, floorId: view.floor.id }
    atlas.onSaveLink({
      id: existing?.id ?? crypto.randomUUID(), name: name.trim(),
      source: door ? { ...source, kind: 'door', openingId: door } : { ...source, kind: 'point', pointMm: start },
      target: { mapId: map.id, floorId: floor.id, pointMm: destination },
      visibility: shared ? 'public' : 'gm', bidirectional: back,
    })
    onClose()
  }}>
    <div className="sw-measure-fields">
      <label className="sw-field"><span>入口名称</span>
        <input type="text" required maxLength={100} value={name} onChange={event => setName(event.currentTarget.value)} />
      </label>
      <label className="sw-field"><span>入口位置</span>
        <select value={door} onChange={event => setDoor(event.currentTarget.value)}>
          <option value="">在图上点选</option>
          {doors.map((entry, index) => <option key={entry.id} value={entry.id}>
            {entry.secret ? '暗门' : '门'} {index + 1}{entry.id === doorId ? ' · 已选中' : ''}
          </option>)}
        </select>
      </label>
    </div>
    {!door && <MapPreview label="入口位置预览" view={view} marker={start} onGesture={(_, p) => setStart(clampPoint(p, view.boundsMm))} />}
    <div className="sw-measure-fields">
      <label className="sw-field"><span>目标地图</span>
        <select value={map.id} onChange={event => { setMapId(event.currentTarget.value); setFloorId(undefined); setPoint(undefined); setError('') }}>
          {maps.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label className="sw-field"><span>目标楼层</span>
        <select value={floor.id} onChange={event => { setFloorId(event.currentTarget.value); setPoint(undefined); setError('') }}>
          {map.floors.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
    </div>
    <p>点选到达位置 · ({destination.x / 1000}, {destination.y / 1000}) 米</p>
    {target ? <MapPreview label="目标落点预览" view={target} marker={destination} onGesture={(_, p) => setPoint(clampPoint(p, target.boundsMm))} />
      : <p role="status">{error || '正在加载目标地图…'}</p>}
    <div className="sw-modal-actions">
      <label className="sw-check"><input type="checkbox" checked={back} onChange={event => setBack(event.currentTarget.checked)} />允许从落点返回</label>
      <label className="sw-check"><input type="checkbox" checked={shared} onChange={event => setShared(event.currentTarget.checked)} />公开入口</label>
      <button type="submit" className="sw-button sw-button-primary" disabled={!target || atlas.busy || !name.trim()}>保存入口</button>
      <button type="button" className="sw-button" onClick={onClose}>取消</button>
    </div>
  </form>
}
