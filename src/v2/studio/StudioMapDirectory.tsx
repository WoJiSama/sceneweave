import { ChevronRight, Folder, FolderOpen, Map, Plus, Search, Upload } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { getIncomingMapLinks, type MapContainerV2, type MapDirectoryV2, type MapLinkV2, type MapSummaryV2 } from '@sceneweave/storage/home-index'
import { HomeUpdatedTime } from './studio-home-ui.js'
import type { HomeIntentHandlers } from './studio-loading.js'
import './studio-map-directory.css'

export type DirectoryExportScope =
  | { kind: 'map'; mapId: string }
  | { kind: 'container'; containerId: string }

export type DirectoryEdit =
  | { kind: 'create-container'; containerKind: MapContainerV2['kind']; name: string; parentId: string | null }
  | { kind: 'rename-container'; id: string; name: string }
  | { kind: 'move-container'; id: string; parentId: string }
  | { kind: 'delete-container'; id: string }
  | { kind: 'rename-map'; id: string; name: string }
  | { kind: 'move-map'; id: string; containerId: string | null }

export interface StudioMapDirectoryProps {
  directory: MapDirectoryV2
  containerId: string | null
  busy: boolean
  onChangeContainer: (id: string | null) => void
  onCreateMap: (containerId: string) => void
  onImportMap: (containerId: string) => void
  onEdit: (edit: DirectoryEdit) => void
  onOpenMap: (id: string) => void
  onDuplicateMap: (id: string) => void
  onDeleteMap: (id: string, incoming: readonly MapLinkV2[]) => void
  onExportScope?: (scope: DirectoryExportScope) => void
  intent?: HomeIntentHandlers
}

type DirectoryForm = { title: string; name: string; submit: (value: string) => void } | {
  title: string
  destination: string
  options: { id: string; label: string }[]
  submit: (value: string) => void
}

const packLabels = new globalThis.Map([
  ['fantasy-medieval', '奇幻中世纪'],
  ['cyberpunk-industrial', '工业赛博朋克'],
])

function mapInfo(map: MapSummaryV2) {
  return <div className="sw-project-info">
    <h3>{map.name || '未命名工程'}</h3>
    <div className="sw-project-meta">
      <span className="sw-tag sw-pack-badge" data-pack={map.packId}>{packLabels.get(map.packId) ?? map.packId}</span>
      <span>{map.floors.length} 层 · {map.roomCount} 间房间 · {map.propCount} 个摆件</span>
      <HomeUpdatedTime updatedAt={map.updatedAt} />
    </div>
  </div>
}

function containerPath(containerId: string, containers: ReadonlyMap<string, MapContainerV2>): MapContainerV2[] {
  const path: MapContainerV2[] = []
  let current = containers.get(containerId)
  while (current) {
    path.unshift(current)
    current = current.parentId ? containers.get(current.parentId) : undefined
  }
  return path
}

export function StudioMapDirectory({
  directory, containerId, busy, onChangeContainer, onCreateMap, onImportMap, onEdit,
  onOpenMap, onDuplicateMap, onDeleteMap, onExportScope, intent,
}: StudioMapDirectoryProps) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase()
  const [form, setForm] = useState<DirectoryForm | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ kind: 'container' | 'map'; id: string } | null>(null)
  const nodes = new globalThis.Map(directory.containers.map(node => [node.id, node]))
  const current = containerId === null ? undefined : nodes.get(containerId)
  const currentId = current?.id ?? null
  const path = current ? containerPath(current.id, nodes) : []
  const childNodes = directory.containers.filter(node => query
    ? node.name.toLocaleLowerCase().includes(query)
    : node.parentId === currentId)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  const maps = directory.maps.filter(map => map.packId !== 'miniatures')
  const childMaps = maps.filter(map => query
    ? (map.name || '未命名工程').toLocaleLowerCase().includes(query)
    : map.containerId === currentId)
  function pathLabel(parentId: string | null) {
    return parentId ? containerPath(parentId, nodes).map(node => node.name).join(' / ') : '根目录'
  }
  const occupied = new Set([
    ...directory.containers.map(node => node.parentId),
    ...maps.map(map => map.containerId),
  ])
  const mapsById = new globalThis.Map(maps.map(map => [map.id, map]))

  function moveOptions(excludeId?: string) {
    return directory.containers.flatMap(node => {
      const branch = containerPath(node.id, nodes)
      return branch.some(group => group.id === excludeId) ? [] : [{ id: node.id, label: branch.map(group => group.name).join(' / ') }]
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
  }

  function changeContainer(id: string | null) {
    setSearch('')
    setForm(null)
    setPendingDelete(null)
    onChangeContainer(id)
  }

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form) return
    const input = new FormData(event.currentTarget)
    const value = String(input.get('value') ?? '').trim()
    if ('name' in form && !value) return
    form.submit(value)
    setForm(null)
  }

  return <section className="sw-home-section sw-project-library" aria-labelledby="sw-projects-heading">
    <header className="sw-section-heading">
      <h2 id="sw-projects-heading" tabIndex={-1}>本地工程库</h2>
      <div className="sw-actions">
        {(maps.length > 0 || nodes.size > 0 || search) && <label className="sw-directory-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={search} aria-label="搜索所有工程和地图" placeholder="搜索所有工程和地图"
            disabled={busy} onChange={event => {
              setSearch(event.target.value)
              setPendingDelete(null)
              setForm(null)
            }} />
        </label>}
        {!query && current && <>
          <button type="button" className="sw-button" disabled={busy} onClick={() => onCreateMap(current.id)} {...intent}>
            <Map size={15} aria-hidden="true" /> 在此新建地图
          </button>
          <button type="button" className="sw-button" disabled={busy} onClick={() => onImportMap(current.id)}>
            <Upload size={15} aria-hidden="true" /> 导入到此
          </button>
        </>}
        {!query && <button type="button" className="sw-button" disabled={busy} onClick={() => setForm({
          name: '', title: current ? '新建分组' : '新建工程',
          submit: name => onEdit({ kind: 'create-container', containerKind: current ? 'group' : 'project', name, parentId: currentId }),
        })}>
          <Plus size={15} aria-hidden="true" /> {current ? '新建分组' : '新建工程'}
        </button>}
      </div>
    </header>
    {query && <div className="sw-map-path">
      <span role="status">找到 {childNodes.length} 个目录、{childMaps.length} 张地图</span>
      <button type="button" onClick={() => setSearch('')}>清除搜索</button>
    </div>}
    {!query && current && <nav className="sw-map-path" aria-label="工程目录">
      <button type="button" disabled={busy} onClick={() => changeContainer(null)}>目录</button>
      {path.map(node => <span key={node.id}>
        <ChevronRight size={13} aria-hidden="true" />
        {node.id === current.id
          ? <span aria-current="page">{node.name}</span>
          : <button type="button" disabled={busy} onClick={() => changeContainer(node.id)}>{node.name}</button>}
      </span>)}
    </nav>}
    {form && <form key={form.title} className="sw-directory-form" onSubmit={submitForm}>
      <label className="sw-field">
        <span>{form.title}</span>
        {'name' in form
          ? <input autoFocus type="text" name="value" defaultValue={form.name} required maxLength={100} disabled={busy} />
          : <select autoFocus name="value" defaultValue={form.destination} disabled={busy}>
            {form.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>}
      </label>
      <div className="sw-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={busy}>保存</button>
        <button type="button" className="sw-button" onClick={() => setForm(null)}>取消</button>
      </div>
    </form>}
    {childNodes.length === 0 && childMaps.length === 0 && <p className="sw-empty-state">
      {query ? '没有匹配项。试试更短的名称。' : current ? '此目录还没有地图。' : '暂无本地工程。新建地图、导入文件，或编辑示范将其存为副本。'}
    </p>}
    {childNodes.length > 0 && <ul className="sw-project-list sw-map-container-list">
      {childNodes.map(node => {
        const empty = !occupied.has(node.id)
        const confirming = empty && pendingDelete?.kind === 'container' && pendingDelete.id === node.id
        const label = node.kind === 'project' ? '工程' : '分组'
        return <li className="sw-directory-row" key={node.id}>
          <button type="button" className="sw-directory-open" disabled={busy} onClick={() => changeContainer(node.id)}>
            {node.kind === 'project' ? <FolderOpen size={19} aria-hidden="true" /> : <Folder size={19} aria-hidden="true" />}
            <span>{node.name}{query && <small>{pathLabel(node.parentId)}</small>}</span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
          <div className="sw-actions">
            <button type="button" className="sw-button" disabled={busy} onClick={() => setForm({
              title: `重命名 ${node.name}`, name: node.name,
              submit: name => onEdit({ kind: 'rename-container', id: node.id, name }),
            })}>重命名</button>
            {node.kind === 'group' && <button type="button" className="sw-button" disabled={busy} onClick={() => setForm({
              title: `移动 ${node.name}`, destination: node.parentId, options: moveOptions(node.id),
              submit: parentId => onEdit({ kind: 'move-container', id: node.id, parentId }),
            })}>移动</button>}
            {onExportScope && <button type="button" className="sw-button" disabled={busy}
              onClick={() => onExportScope({ kind: 'container', containerId: node.id })}>导出</button>}
            {empty && <button type="button" className="sw-button sw-button-danger" disabled={busy} onClick={() => {
              if (confirming) {
                setPendingDelete(null)
                onEdit({ kind: 'delete-container', id: node.id })
              } else {
                setPendingDelete({ kind: 'container', id: node.id })
              }
            }}>{confirming ? `确认删除${label}` : `删除${label}`}</button>}
            {confirming && <button type="button" className="sw-button" onClick={() => setPendingDelete(null)}>取消</button>}
          </div>
          {confirming && <div className="sw-directory-deletion" role="status">
            <p>删除空{label}「{node.name}」？</p>
          </div>}
        </li>
      })}
    </ul>}
    {childMaps.length > 0 && <ul className="sw-project-list">
      {childMaps.map(map => {
        const confirming = pendingDelete?.kind === 'map' && pendingDelete.id === map.id
        const incoming = confirming ? getIncomingMapLinks(directory.links, map.id, mapsById) : []
        return <li key={map.id} className={confirming ? 'sw-project-row sw-directory-confirming' : 'sw-project-row'}>
          <div className="sw-directory-entry">{mapInfo(map)}{query && <small>{pathLabel(map.containerId)}</small>}</div>
          <div className="sw-project-actions">
            <button type="button" className="sw-button" disabled={busy} onClick={() => onOpenMap(map.id)} {...intent}>继续编辑</button>
            <button type="button" className="sw-button" disabled={busy} onClick={() => onDuplicateMap(map.id)}>复制</button>
            <button type="button" className="sw-button" disabled={busy} onClick={() => setForm({
              title: `重命名 ${map.name}`, name: map.name,
              submit: name => onEdit({ kind: 'rename-map', id: map.id, name }),
            })}>重命名</button>
            {(directory.containers.length > 0 || current) && <button type="button" className="sw-button" disabled={busy} onClick={() => setForm({
              title: `移动 ${map.name}`, destination: map.containerId ?? '',
              options: [{ id: '', label: '独立地图' }, ...moveOptions()],
              submit: containerId => onEdit({ kind: 'move-map', id: map.id, containerId: containerId || null }),
            })}>移动</button>}
            {onExportScope && <button type="button" className="sw-button" disabled={busy}
              onClick={() => onExportScope({ kind: 'map', mapId: map.id })}>导出</button>}
            <button type="button" className="sw-button sw-button-danger" disabled={busy} onClick={() => {
              if (confirming) {
                setPendingDelete(null)
                onDeleteMap(map.id, incoming)
              } else {
                setPendingDelete({ kind: 'map', id: map.id })
              }
            }}>{confirming ? '确认删除' : '删除'}</button>
            {confirming && <button type="button" className="sw-button" onClick={() => setPendingDelete(null)}>取消</button>}
          </div>
          {confirming && <div className="sw-directory-deletion" role="status">
            {incoming.length ? <>
              <p>删除后，{incoming.length} 个关联入口将待关联。</p>
              <ul>{incoming.map(link => {
                const otherId = link.source.mapId === map.id ? link.target?.mapId : link.source.mapId
                return <li key={link.id}>{mapsById.get(otherId ?? '')?.name || '未命名地图'} · {link.name}</li>
              })}</ul>
            </> : <p>删除后将失去这份本地地图。</p>}
          </div>}
        </li>
      })}
    </ul>}
  </section>
}
