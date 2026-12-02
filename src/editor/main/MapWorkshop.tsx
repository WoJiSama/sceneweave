import { useEffect, useRef, useState } from 'react'
import { Layers2, Map, Plus } from 'lucide-react'
import type { SceneCommand } from '../../shared/commands/commands'
import type { CompositionCommand } from '../../shared/model/appearance'
import { INITIAL_MAP_CELLS, mapGrid, owningMapPlace, visibleMapFloors } from '../../shared/floors/map-layout'
import type { MapBasis, MapEndpoint, MapGrid, MapLink } from '../../shared/floors/map-layout'
import { defaultDisplayFloorId } from '../../shared/floors/output'
import type { SceneDocument } from '../../shared/model/scene'
import { MAP_DRAG_TYPE } from '../native-canvas/MapCanvasOverlay'
import { newId } from './runtime'
import './map-workshop.css'

export interface MapRouteIntent { id: string; name: string; targetFloorId: string; direction: MapLink['direction'] }

interface Props {
  scene: SceneDocument
  floorId: string
  disabled: boolean
  canReturn: boolean
  showEntries: boolean
  underlayId?: string
  onSelect: (id: string) => void
  onReturn: () => void
  onUnderlay: (id?: string) => void
  onAlign: (id: string) => void
  onShowEntries: () => void
  onChange: (commands: CompositionCommand[], select?: string) => void
  onLink: (intent: MapRouteIntent, from?: MapEndpoint) => void
  onCopy: (name: string, asLevel: boolean) => void
  onAssignBasis: (basisId: string, versionId: string, sourceFloorId: string, name: string) => void
  onOpenInstance: (id: string) => void
}

export default function MapWorkshop({ scene, floorId, disabled, canReturn, showEntries, underlayId, onSelect, onReturn, onUnderlay, onAlign, onShowEntries, onChange, onLink, onCopy, onAssignBasis, onOpenInstance }: Props) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [placeName, setPlaceName] = useState('')
  const [target, setTarget] = useState('')
  const [linkName, setLinkName] = useState('')
  const [direction, setDirection] = useState<MapLink['direction']>('both')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const place = owningMapPlace(scene, floorId), places = Object.values(scene.mapLayout?.places ?? {})
  const links = Object.values(scene.mapLayout?.links ?? {})
  const floors = visibleMapFloors(scene)
  const ungrouped = floors.filter(floor => !places.some(row => row.levels.some(level => level.floorId === floor.id)))
  const linkedFloors = new Set(links.flatMap(link => [link.from.floorId, link.to.floorId]))
  const drafts = Object.values(scene.mapLayout?.draftRoutes ?? {})
  const others = floors.filter(floor => floor.id !== floorId)
  const pending = Object.values(scene.mapLayout?.instances ?? {}).filter(instance => !instance.levels)
  const grid = mapGrid(scene, floorId)
  const entryFloorId = defaultDisplayFloorId(scene)
  const currentLevel = place?.levels.findIndex(level => level.floorId === floorId) ?? -1
  const describedFloor = (id: string) => scene.floors[id]?.name ?? '地图'
  const select = (id: string) => { setOpen(false); onSelect(id) }
  const copy = (asLevel: boolean) => {
    setOpen(false)
    onCopy(name.trim() || `${describedFloor(floorId)} · 副本`.slice(0, 80), asLevel)
    setName('')
  }
  const mapButton = (id: string) => <button type="button" key={id} disabled={disabled} className="map-workshop__row"
    aria-pressed={id === floorId} draggable={!disabled && id !== floorId} onDragStart={event => {
      event.dataTransfer.setData(MAP_DRAG_TYPE, id); event.dataTransfer.effectAllowed = 'link'
    }} onDragEnd={() => setOpen(false)} onClick={() => select(id)}>{describedFloor(id)}</button>
  const addMap = (asLevel: boolean) => {
    const id = newId(), size = grid.sizeMm * INITIAL_MAP_CELLS
    const boundsMm = { x: 0, y: 0, width: size, height: size }
    const commands: SceneCommand[] = [
      { type: 'createFloor', id, name: name.trim() || (asLevel ? '新楼层' : '新地图'), boundsMm, outputBoundsMm: boundsMm, newLayerId: newId(), layerName: '基础图层' },
      { type: 'setMapGrid', floorId: id, grid: { sizeMm: grid.sizeMm, visible: true } },
    ]
    if (asLevel && place) commands.push({ type: 'setMapPlace', place: { ...place, levels: [...place.levels, { floorId: id, offsetMm: { x: 0, y: 0 } }] } })
    setName(''); setOpen(false); onChange(commands, id)
  }
  const draftIntent = (): MapRouteIntent => ({ id: newId(), name: linkName.trim() || `通往${describedFloor(target)}`.slice(0, 80), targetFloorId: target, direction })
  const reorderLevel = (step: number) => {
    if (!place) return
    const levels = [...place.levels], next = currentLevel + step
    if (!levels[next]) return
    const [moving] = levels.splice(currentLevel, 1)
    levels.splice(next, 0, moving)
    onChange([{ type: 'setMapPlace', place: { ...place, levels } }])
  }
  return <div className="map-workshop" ref={root}>
    <button type="button" ref={trigger} className="map-workshop__trigger secondary" aria-label="切换地图" aria-expanded={open} disabled={disabled && !open} onClick={() => setOpen(value => !value)}>
      <Map size={16} aria-hidden="true"/>地图
    </button>
    {canReturn && <button type="button" className="secondary" disabled={disabled} onClick={onReturn}>返回入口</button>}
    {open && <section className="map-workshop__panel" aria-label="地编列表">
      <div className="map-workshop__heading"><strong>地编列表</strong><button type="button" className="secondary" aria-pressed={showEntries} onClick={onShowEntries}>显示入口</button></div>
      {places.map(row => <section key={row.id} className="map-workshop__place">
        <h3>{row.name}</h3>
        {row.levels.map(level => mapButton(level.floorId))}
        {!links.some(link => {
          const ids = new Set(row.levels.map(level => level.floorId))
          return ids.has(link.from.floorId) !== ids.has(link.to.floorId)
        }) && <small>未连接地图</small>}
      </section>)}
      {ungrouped.filter(floor => linkedFloors.has(floor.id) || floor.id === entryFloorId).map(floor => mapButton(floor.id))}
      {ungrouped.some(floor => !linkedFloors.has(floor.id) && floor.id !== entryFloorId) && <section className="map-workshop__place">
        <h3>未连接地图</h3>
        {ungrouped.filter(floor => !linkedFloors.has(floor.id) && floor.id !== entryFloorId).map(floor => mapButton(floor.id))}
      </section>}
      {pending.map(instance => <button className="map-workshop__row" type="button" key={instance.id} disabled={disabled}
        onClick={() => { setOpen(false); onOpenInstance(instance.id) }}>{instance.name} · 打开舱室</button>)}
      <fieldset disabled={disabled}>
        <label>新地图名称<input value={name} maxLength={80} placeholder="新地图" onChange={event => setName(event.target.value)}/></label>
        <div className="map-workshop__actions">
          <button type="button" className="secondary" onClick={() => addMap(false)}><Plus size={14} aria-hidden="true"/>新建地图</button>
          {place && <button type="button" className="secondary" onClick={() => addMap(true)}>新建楼层</button>}
          <button type="button" className="secondary" onClick={() => copy(false)}>复制地图</button>
          {place && <button type="button" className="secondary" onClick={() => copy(true)}>复制为楼层</button>}
        </div>
      </fieldset>
      <details>
        <summary>地点与楼层</summary>
        <fieldset disabled={disabled}>
          <label>地点名称<input value={placeName} placeholder={place?.name ?? '新地点'} maxLength={80} onChange={event => setPlaceName(event.target.value)}/></label>
          <button type="button" className="secondary" onClick={() => {
            const id = place?.id ?? newId()
            onChange([{ type: 'setMapPlace', place: { id, name: placeName.trim() || place?.name || describedFloor(floorId).slice(0, 80), levels: place?.levels ?? [{ floorId, offsetMm: { x: 0, y: 0 } }] } }])
            setPlaceName('')
          }}>{place ? '更新地点名称' : '将当前地图设为地点'}</button>
          {!place && places.length > 0 && <label>加入已有地点<select aria-label="加入已有地点" value="" onChange={event => {
            const row = scene.mapLayout?.places[event.target.value]
            if (row) onChange([{ type: 'setMapPlace', place: { ...row, levels: [...row.levels, { floorId, offsetMm: { x: 0, y: 0 } }] } }])
          }}><option value="">选择地点</option>{places.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
          {place && <label><span><Layers2 size={14} aria-hidden="true"/>叠看楼层</span><select aria-label="叠看楼层" value={underlayId ?? ''} onChange={event => onUnderlay(event.target.value || undefined)}>
            <option value="">只看当前地图</option>
            {place.levels.filter(level => level.floorId !== floorId).map(level => <option key={level.floorId} value={level.floorId}>{describedFloor(level.floorId)}</option>)}
          </select></label>}
          {underlayId && <button type="button" className="secondary" onClick={() => { setOpen(false); onAlign(underlayId) }}>点选两层落点对齐</button>}
          {place && place.levels.length > 1 && <div className="map-workshop__actions">
            <button type="button" className="secondary" disabled={currentLevel <= 0} onClick={() => reorderLevel(-1)}>当前层前移</button>
            <button type="button" className="secondary" disabled={currentLevel >= place.levels.length - 1} onClick={() => reorderLevel(1)}>当前层后移</button>
          </div>}
        </fieldset>
      </details>
      <details>
        <summary>连接与路线总览</summary>
        {links.length + drafts.length > 0 && <ul className="map-workshop__routes">{links.map(link => <li key={link.id}>
          <span>{describedFloor(link.from.floorId)} {link.direction === 'both' ? '↔' : '→'} {describedFloor(link.to.floorId)} · {link.name}</span>
          {link.from.floorId === floorId && <button type="button" className="secondary" disabled={disabled} onClick={() => {
            setOpen(false)
            onLink({ id: link.id, name: link.name, targetFloorId: link.to.floorId, direction: link.direction }, link.from)
          }}>重选终点</button>}
          <button type="button" className="secondary" disabled={disabled} aria-label={`移除连接 ${link.name}`} onClick={() => onChange([{ type: 'removeMapLink', id: link.id }])}>移除</button>
        </li>)}{drafts.map(route => <li key={route.id}><span>{describedFloor(route.fromFloorId)} {route.direction === 'both' ? '↔' : '→'} {describedFloor(route.toFloorId)} · {route.name}（草稿）</span>
          {route.fromFloorId === floorId && <button type="button" className="secondary" disabled={disabled} onClick={() => { setOpen(false); onLink({ ...route, targetFloorId: route.toFloorId }) }}>选落点</button>}
          <button type="button" className="secondary" disabled={disabled} aria-label={`移除路线草稿 ${route.name}`} onClick={() => onChange([{ type: 'removeMapLink', id: route.id }])}>移除</button>
        </li>)}</ul>}
        <fieldset disabled={disabled || !others.length}>
          <label>目标地图<select aria-label="目标地图" value={target} onChange={event => setTarget(event.target.value)}><option value="">选择地图</option>{others.map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}</select></label>
          <label>入口名称<input value={linkName} maxLength={80} onChange={event => setLinkName(event.target.value)}/></label>
          <label>通行方向<select value={direction} onChange={event => setDirection(event.target.value as MapLink['direction'])}><option value="both">双向</option><option value="forward">单向</option></select></label>
          <div className="map-workshop__actions">
            <button type="button" className="secondary" disabled={!others.some(floor => floor.id === target)} onClick={() => { setOpen(false); onLink(draftIntent()) }}>链接到其他地图</button>
            <button type="button" className="secondary" disabled={!others.some(floor => floor.id === target)} onClick={() => {
              const { id, name, direction } = draftIntent()
              onChange([{ type: 'setMapDraftRoute', route: { id, name, direction, fromFloorId: floorId, toFloorId: target } }])
            }}>保存路线草稿</button>
          </div>
        </fieldset>
      </details>
      <MapBases key={floorId} scene={scene} floorId={floorId} disabled={disabled} onChange={onChange}
        onEdit={select} onAssignBasis={(...values) => { setOpen(false); onAssignBasis(...values) }}/>
      <MapScale key={`${floorId}:${JSON.stringify(grid)}`} grid={grid} disabled={disabled} onChange={grid => onChange([{ type: 'setMapGrid', floorId, grid }])}/>
    </section>}
  </div>
}

function MapBases({ scene, floorId, disabled, onEdit, onChange, onAssignBasis }: Pick<Props, 'scene' | 'floorId' | 'disabled' | 'onChange' | 'onAssignBasis'> & { onEdit: (id: string) => void }) {
  const [name, setName] = useState('')
  const [basisId, setBasisId] = useState('')
  const [selectedVersion, setSelectedVersion] = useState('')
  const [arrival, setArrival] = useState('')
  const [instanceName, setInstanceName] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [keepLocal, setKeepLocal] = useState(false)
  const place = owningMapPlace(scene, floorId)
  const all = Object.values(scene.mapLayout?.bases ?? {})
  const edits = all.filter(basis => basis.sourcePlaceId === place?.id)
  const basis = all.find(row => row.id === basisId)
  const version = basis?.versions.find(row => row.id === selectedVersion) ?? basis?.versions.at(-1)
  const arrivalLevel = version?.levels.find(level => level.sourceFloorId === arrival) ?? version?.levels[0]
  const instances = Object.values(scene.mapLayout?.instances ?? {}).filter(instance => instance.basisId === basisId)
  const choice = checked.filter(id => instances.some(instance => instance.id === id))
  const publish = (basis?: MapBasis) => {
    if (!place) return
    const id = basis?.id ?? newId()
    const versionId = newId()
    onChange([{ type: 'publishMapBasis', id, versionId, name: name.trim() || basis?.name || place.name, sourcePlaceId: place.id }])
    setName(''); setBasisId(id); setSelectedVersion(versionId); setChecked([])
  }
  return <details>
    <summary>基准与实例</summary>
    <fieldset disabled={disabled}>
      {place && <><label>基准名称<input maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder={place.name}/></label>
        <button className="secondary" type="button" onClick={() => publish()}>另存为新基准</button>
        {edits.map(basis => <button key={basis.id} className="secondary" type="button" onClick={() => publish(basis)}>发布新版 · {basis.name}</button>)}
      </>}
      {!!all.length && <label>基准图<select aria-label="基准图" value={basisId} onChange={event => { setBasisId(event.target.value); setSelectedVersion(''); setArrival(''); setChecked([]) }}>
        <option value="">选择基准图</option>{all.map(basis => <option value={basis.id} key={basis.id}>{basis.name}</option>)}
      </select></label>}
      {basis && version && arrivalLevel && <>
        <button className="secondary" type="button" onClick={() => onEdit(scene.mapLayout!.places[basis.sourcePlaceId].levels[0].floorId)}>编辑基准图</button>
        <label>基准版本<select aria-label="基准版本" value={version.id} onChange={event => setSelectedVersion(event.target.value)}>
          {basis.versions.map((row, index) => <option key={row.id} value={row.id}>第 {index + 1} 版 · {row.levels.length} 张图</option>)}
        </select></label>
        <label>抵达楼层<select aria-label="抵达楼层" value={arrivalLevel.sourceFloorId} onChange={event => setArrival(event.target.value)}>
          {version.levels.map(level => <option key={level.sourceFloorId} value={level.sourceFloorId}>{scene.floors[level.floorId].name}</option>)}
        </select></label>
        <label>实例名称<input value={instanceName} maxLength={80} placeholder={basis.name} onChange={event => setInstanceName(event.target.value)}/></label>
        <button className="secondary" type="button" onClick={() => onAssignBasis(basis.id, version.id, arrivalLevel.sourceFloorId, instanceName.trim() || basis.name)}>为选中入口采用基准</button>
        <small>已被 {instances.length} 个地点引用</small>
        {instances.map(instance => <label key={instance.id} className="map-workshop__check"><input type="checkbox" checked={choice.includes(instance.id)}
          onChange={event => setChecked(current => event.target.checked ? [...current, instance.id] : current.filter(id => id !== instance.id))}/>{instance.name}</label>)}
        {!!instances.length && <>
          <label className="map-workshop__check"><input type="checkbox" checked={keepLocal} onChange={event => setKeepLocal(event.target.checked)}/>保留有冲突的已有布置</label>
          <button className="secondary" type="button" disabled={!choice.length} onClick={() => onChange([{ type: 'syncMapInstances', basisId, versionId: version.id, ids: choice, keepLocal }])}>同步选中的地点</button>
        </>}
      </>}
    </fieldset>
  </details>
}

function MapScale({ grid, disabled, onChange }: { grid: MapGrid; disabled: boolean; onChange: (grid: MapGrid) => void }) {
  const [visible, setVisible] = useState(grid.visible)
  const [unit, setUnit] = useState<NonNullable<MapGrid['scale']>['unit'] | ''>(grid.scale?.unit ?? '')
  const [distance, setDistance] = useState(grid.scale?.distancePerCell ?? 1)
  return <details>
    <summary>网格与比例</summary>
    <fieldset disabled={disabled}>
      <label className="map-workshop__check"><input type="checkbox" checked={visible} onChange={event => setVisible(event.target.checked)}/>显示格线</label>
      <label>距离单位<select value={unit} onChange={event => setUnit(event.target.value as typeof unit)}><option value="">按格计量</option><option value="m">米</option><option value="ft">英尺</option><option value="nmi">海里</option></select></label>
      {unit && <label>每格距离<input type="number" min="0.000001" max="1000000" step="any" value={distance} onChange={event => setDistance(event.target.valueAsNumber)}/></label>}
      <button type="button" className="secondary" disabled={!!unit && (!Number.isFinite(distance) || distance <= 0 || distance > 1_000_000)} onClick={() => onChange({ sizeMm: grid.sizeMm, visible, ...(unit ? { scale: { unit, distancePerCell: distance } } : {}) })}>保存网格设置</button>
    </fieldset>
  </details>
}
