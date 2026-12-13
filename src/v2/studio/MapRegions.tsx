import { useState } from 'react'
import { getTacticalGrid, type BoundsMm, type MapRegionV2, type WorldStore, type WorldViewV2 } from '@sceneweave/core'
import { ExportCrop } from './ExportCrop.js'
import { formatSize } from './MapUnits.js'

interface RegionPanelProps {
  view: WorldViewV2
  store: WorldStore
  onFocus: (bounds: BoundsMm) => void
  onShare: (bounds: BoundsMm) => void
}

export function MapRegions({ view, store, onFocus, onShare }: RegionPanelProps) {
  const floorId = view.floor.id
  const regions = store.getSnapshot().regions?.filter(region => region.floorId === floorId) ?? []
  const [editing, setEditing] = useState<MapRegionV2 | 'new' | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [bounds, setBounds] = useState(view.boundsMm)
  function edit(region?: MapRegionV2) {
    setError('')
    setEditing(region ?? 'new')
    setName(region?.name ?? '')
    setBounds(region?.boundsMm ?? view.boundsMm)
  }
  if (editing) return <form className="sw-map-settings" onSubmit={event => {
    event.preventDefault()
    if (!name.trim()) return
    if (editing !== 'new' && name.trim() === editing.name && (['x', 'y', 'width', 'height'] as const).every(key => bounds[key] === editing.boundsMm[key])) {
      setEditing(null)
      return
    }
    if (!store.saveMapRegion({ id: editing === 'new' ? undefined : editing.id, name: name.trim(), floorId, boundsMm: bounds })) {
      setError('无法保存区域，请检查名称和所选范围。')
      return
    }
    setEditing(null)
  }}>
    <label className="sw-field"><span>区域名称</span>
      <input type="text" required maxLength={100} placeholder="例如 王城广场" value={name} onChange={event => setName(event.currentTarget.value)} />
    </label>
    <ExportCrop view={view} bounds={bounds} regionEditor onChange={box => setBounds(box ?? view.boundsMm)} />
    {error && <p className="sw-error-banner" role="alert">{error}</p>}
    <div className="sw-modal-actions">
      <button className="sw-button sw-button-primary" type="submit" disabled={!name.trim()}>保存区域</button>
      <button className="sw-button" type="button" onClick={() => setEditing(null)}>取消</button>
    </div>
  </form>
  return <>
    <p>保存本层常用的取景范围，方便定位和单独出图。区域名称仅主持人可见。</p>
    {regions.map(region => <div className="sw-region-row" key={region.id}>
      <div className="sw-item-info"><strong>{region.name}</strong>
        <small>{formatSize(region.boundsMm.width, region.boundsMm.height, getTacticalGrid(view))}</small>
      </div>
      <div className="sw-modal-actions">
        <button className="sw-button" type="button" onClick={() => onFocus(region.boundsMm)}>定位</button>
        <button className="sw-button" type="button" onClick={() => onShare(region.boundsMm)}>导出区域玩家图</button>
        <button className="sw-button" type="button" onClick={() => edit(region)}>编辑区域</button>
        <button className="sw-button sw-button-danger" type="button" onClick={() => store.deleteMapRegion(region.id)}>移除区域</button>
      </div>
    </div>)}
    <button type="button" className="sw-button sw-button-primary" onClick={() => edit()}>新建区域</button>
  </>
}
