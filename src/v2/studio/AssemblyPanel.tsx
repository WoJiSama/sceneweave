import { ArrowUpRight, Box, Copy, Download, Move, Plus, Trash2 } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import {
  assemblySceneryKeepIssue, detachAssemblyMap, filterWorldForAudience, getAssemblyFloors, getAssemblyFocus, getTacticalGrid, planAssemblyDuplicate, planAssemblyImport,
  planAssemblyMove, planAssemblyUpdate, type AssemblyImportV2, type AssemblyPlacementV2, type AssemblyReferenceV2,
  type AssemblySceneryChange, type AssemblySceneryMode, type AssemblyV2, type Id, type PointMm, type WorldDocumentV2, type WorldStore,
} from '@sceneweave/core'
import { exportMapArchive, type MapLinkV2, type MapSummaryV2 } from '@sceneweave/storage'
import { MapPreview } from './MapPreview.js'
import { CoordinateField, formatSize } from './MapUnits.js'
import { downloadBlob } from './StudioModals.js'
import './assembly.css'

interface AssemblyPanelProps {
  store: WorldStore
  doc: WorldDocumentV2
  floorId: Id
  maps: readonly MapSummaryV2[]
  links?: readonly MapLinkV2[]
  loadLinks?: () => Promise<readonly MapLinkV2[]>
  loadMap: (id: Id) => Promise<WorldDocumentV2 | undefined>
  onFocus: (focus: ReturnType<typeof getAssemblyFocus>) => void
  onSaveMap: (doc: WorldDocumentV2) => Promise<void>
  busy?: boolean
}

type Draft = { kind: 'import'; source: WorldDocumentV2; placement: AssemblyImportV2 }
  | { kind: 'move' | 'copy'; id: Id; placement: AssemblyPlacementV2 }
  | { kind: 'update'; id: Id; source: WorldDocumentV2; updatedAt: number; placement: AssemblyPlacementV2; sceneryMode: AssemblySceneryMode }
type Confirmation = { kind: 'detach' | 'remove'; id: Id }

const labels = { import: '放置建筑', move: '应用移动和旋转', copy: '放置建筑副本' }
const directions = [0, 1, 2, 3] as const
const messageOf = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const emptyLinks: readonly MapLinkV2[] = []
const sceneryKinds = { note: '招牌或注记', prop: '摆件', token: '棋子' }
const sceneryActions = { added: '新增', changed: '修改', removed: '删除' }

function referencesTo(mapId: Id, links: readonly MapLinkV2[]): AssemblyReferenceV2[] {
  const refs: AssemblyReferenceV2[] = []
  for (const { source, target, visibility } of links) {
    if (source.mapId === mapId) refs.push({ ...source, visibility })
    if (target?.mapId === mapId) refs.push({ ...target, visibility })
  }
  return refs
}

function initialAnchor(doc: WorldDocumentV2, floorId: Id): PointMm {
  const { x, y, width, height } = filterWorldForAudience(doc, 'gm', floorId).boundsMm
  return { x: x + Math.round(width / 2), y: y + Math.round(height / 2) }
}

function getPreview(doc: WorldDocumentV2, draft: Draft, references: readonly AssemblyReferenceV2[]): {
  doc?: WorldDocumentV2; outline?: ReturnType<typeof getAssemblyFocus>['boundsMm']; floors?: number;
  sceneryChanges?: AssemblySceneryChange[]; error?: string;
} {
  try {
    const update = draft.kind === 'update' ? planAssemblyUpdate(doc, draft.id, draft.source, draft.updatedAt, references, draft.sceneryMode) : undefined
    const result = update ?? (draft.kind === 'import' ? planAssemblyImport(doc, draft.source, draft.placement)
      : draft.kind === 'move' ? planAssemblyMove(doc, draft.id, draft.placement, references) : planAssemblyDuplicate(doc, draft.id, draft.placement))
    const focus = getAssemblyFocus(result.doc, result.assembly.id, draft.placement.floorId)
    return { doc: result.doc, outline: focus.boundsMm, floors: getAssemblyFloors(result.doc, result.assembly.id).length, sceneryChanges: update?.sceneryChanges }
  } catch (error) {
    return { error: messageOf(error) }
  }
}

export function AssemblyPanel({ store, doc, floorId, maps, links = emptyLinks, loadLinks, loadMap, onFocus, onSaveMap, busy = false }: AssemblyPanelProps) {
  const titleId = useId()
  const [sourceId, setSourceId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [detachName, setDetachName] = useState('')
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<string>()
  const [pending, setPending] = useState(false)
  const [confirmUpdate, setConfirmUpdate] = useState(false)
  const candidates = maps.filter(map => map.id !== doc.id && map.packId !== 'miniatures')
  const selected = candidates.find(map => map.id === sourceId) ?? candidates.find(map => map.packId === doc.packId) ?? candidates[0]
  const canEdit = !busy && !pending
  const plan = useMemo(() => draft && getPreview(doc, draft, referencesTo(doc.id, links)), [doc, draft, links])
  const targetFloor = draft && doc.floors.find(floor => floor.id === draft.placement.floorId)
  const baseView = useMemo(() => targetFloor && filterWorldForAudience(doc, 'gm', targetFloor.id), [doc, targetFloor])
  const previewView = useMemo(() => plan?.doc && targetFloor ? filterWorldForAudience(plan.doc, 'gm', targetFloor.id) : baseView,
    [baseView, plan, targetFloor])

  function clearFeedback() {
    setStatus(undefined)
    setError(undefined)
  }

  async function currentReferences() {
    try {
      return referencesTo(doc.id, loadLinks ? await loadLinks() : links)
    } catch {
      throw new Error('无法核对最新的跨图入口，请重试。')
    }
  }

  async function openSource(summary: MapSummaryV2, group?: AssemblyV2) {
    clearFeedback()
    setDraft(null)
    setConfirmation(null)
    setConfirmUpdate(false)
    setPending(true)
    try {
      const source = await loadMap(summary.id)
      if (!source) throw new Error('本地库中找不到这张来源地图。')
      setSourceId(source.id)
      if (group) {
        const sceneryMode = assemblySceneryKeepIssue(store.getSnapshot(), group, source) ? 'source' : 'keep-local'
        setDraft({ kind: 'update', id: group.id, source, updatedAt: summary.updatedAt, sceneryMode, placement: {
          floorId: group.floorId, anchorMm: group.anchorMm, quarterTurns: group.quarterTurns,
        } })
      } else {
        const floor = source.floors.find(floor => floor.index === 0) ?? source.floors[0]
        setDraft({ kind: 'import', source, placement: { sourceFloorId: floor.id, floorId,
          anchorMm: initialAnchor(store.getSnapshot(), floorId), quarterTurns: 0, sourceUpdatedAt: summary.updatedAt } })
      }
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setPending(false)
    }
  }

  function keepBoth(draft: Extract<Draft, { kind: 'update' }>) {
    const current = store.getSnapshot()
    const original = current.assemblies?.find(group => group.id === draft.id)
    const floor = draft.source.floors.find(floor => floor.id === original?.source?.floorId)
      ?? draft.source.floors.find(floor => floor.index === 0) ?? draft.source.floors[0]
    const anchorMm = { ...draft.placement.anchorMm }
    if (original) anchorMm.x += getAssemblyFocus(current, original.id).boundsMm.width + getTacticalGrid(current).sizeMm
    clearFeedback()
    setConfirmUpdate(false)
    setDraft({ kind: 'import', source: draft.source, placement: {
      ...draft.placement, anchorMm, sourceFloorId: floor.id, sourceUpdatedAt: draft.updatedAt,
      includeBaseGround: original?.source?.includeBaseGround,
    } })
  }

  function edit(group: AssemblyV2, kind: 'move' | 'copy') {
    clearFeedback()
    setConfirmation(null)
    const anchorMm = { ...group.anchorMm }
    if (kind === 'copy') anchorMm.x += getAssemblyFocus(doc, group.id).boundsMm.width + getTacticalGrid(doc).sizeMm
    setDraft({ kind, id: group.id, placement: { anchorMm, floorId: group.floorId, quarterTurns: group.quarterTurns } })
  }

  function changePlacement(patch: Partial<AssemblyPlacementV2>) {
    setError(undefined)
    setDraft(current => {
      if (!current) return current
      if (current.kind === 'import') return { ...current, placement: { ...current.placement, ...patch } }
      return { ...current, placement: { ...current.placement, ...patch } }
    })
  }

  async function apply() {
    if (!draft || !plan?.doc) return
    clearFeedback()
    if (draft.kind === 'update' && !confirmUpdate) {
      setConfirmUpdate(true)
      return
    }
    const recheckLinks = draft.kind === 'update' || draft.kind === 'move'
    if (recheckLinks) setPending(true)
    try {
      const references = recheckLinks ? await currentReferences() : []
      if (draft.kind === 'update') {
        if (store.getSnapshot() !== doc) {
          setConfirmUpdate(false)
          throw new Error('本地图在确认期间发生变化。请核对新预览再确认。')
        }
        const assembly = store.updateAssemblyFromSource(draft.id, draft.source, draft.updatedAt, references, draft.sceneryMode)
        setDraft(null)
        setConfirmUpdate(false)
        setStatus(`已在原位置更新「${assembly.name}」。可用撤销恢复本地版本。`)
        return
      }
      const assembly = draft.kind === 'import' ? store.placeAssembly(draft.source, draft.placement)
        : draft.kind === 'move' ? store.moveAssembly(draft.id, draft.placement, references) : store.duplicateAssembly(draft.id, draft.placement)
      setDraft(null)
      setStatus(draft.kind === 'move' ? `已移动「${assembly.name}」。` : `已放置「${assembly.name}」。`)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      if (recheckLinks) setPending(false)
    }
  }

  async function detach(id: Id, download: boolean) {
    clearFeedback()
    setPending(true)
    try {
      const standalone = detachAssemblyMap(store.getSnapshot(), id, crypto.randomUUID(), detachName)
      if (download) {
        const bytes = exportMapArchive({ maps: [{ doc: standalone, containerId: null }], containers: [], links: [] })
        const safeName = standalone.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim()
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${safeName || '建筑'}.sceneweave-maps.zip`)
      } else await onSaveMap(standalone)
      setConfirmation(null)
      setStatus(download ? `已下载「${standalone.name}」地图包。` : `已将「${standalone.name}」存为独立地图。`)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setPending(false)
    }
  }

  function enter(group: AssemblyV2, destinationId: Id) {
    try {
      onFocus(getAssemblyFocus(store.getSnapshot(), group.id, destinationId))
    } catch (reason) {
      setError(messageOf(reason))
    }
  }

  function confirm(group: AssemblyV2, kind: Confirmation['kind']) {
    clearFeedback()
    setDraft(null)
    setConfirmation({ kind, id: group.id })
    if (kind === 'detach') setDetachName(group.name)
  }

  async function remove(group: AssemblyV2) {
    clearFeedback()
    setPending(true)
    try {
      const references = await currentReferences()
      if (store.removeAssembly(group.id, references)) {
        setConfirmation(null)
        setStatus(`已移除「${group.name}」。可用撤销恢复。`)
      } else {
        setError(store.getLastError() ?? '移除建筑组失败，请检查图层锁定状态。')
      }
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setPending(false)
    }
  }

  const groups = doc.assemblies ?? []
  const groupsById = new Map(groups.map(group => [group.id, group]))
  const updating = draft?.kind === 'update' ? groupsById.get(draft.id) : undefined
  const keepIssue = updating && draft?.kind === 'update' ? assemblySceneryKeepIssue(doc, updating, draft.source) : undefined
  const changeSceneryMode = (mode: AssemblySceneryMode) => {
    if (draft?.kind !== 'update') return
    clearFeedback()
    setConfirmUpdate(false)
    setDraft({ ...draft, sceneryMode: mode })
  }
  return <section className="sw-assembly" aria-labelledby={titleId}>
    <h3 id={titleId}>建筑拼装</h3>
    <div className="sw-assembly-source">
      {candidates.length ? <>
        <label className="sw-field"><span>来源地图</span>
          <select value={selected?.id ?? ''} disabled={!canEdit} onChange={event => {
            clearFeedback()
            setDraft(null)
            setSourceId(event.currentTarget.value)
          }}>
            {candidates.map(map => <option value={map.id} key={map.id}>{map.name}{map.packId === doc.packId ? '' : ' · 主题不同'}</option>)}
          </select>
        </label>
        <button type="button" className="sw-button sw-button-primary" disabled={!canEdit || !selected || selected.packId !== doc.packId}
          onClick={() => { if (selected) void openSource(selected) }}><Plus size={15} aria-hidden="true" /> 预览放置</button>
        {selected && selected.packId !== doc.packId && <p>将来源地图的主题调整为本图主题后即可放置。</p>}
      </> : <p>从首页创建或导入一张地图后，可从本地库选择它。</p>}
    </div>

    {draft && targetFloor && previewView && baseView && <form className="sw-assembly-placement" onSubmit={event => { event.preventDefault(); void apply() }}>
      <fieldset disabled={!canEdit}>
        <legend>{draft.kind === 'import' ? `放置「${draft.source.name}」`
          : `${draft.kind === 'update' ? '原位更新' : draft.kind === 'copy' ? '复制' : '调整'}「${groupsById.get(draft.id)?.name ?? '建筑'}」`}</legend>
        {draft.kind === 'update' ? <p>{targetFloor.name} · {draft.placement.quarterTurns * 90}° · 落点
          ({draft.placement.anchorMm.x / 1000}, {draft.placement.anchorMm.y / 1000}) 米</p>
        : <div className="sw-assembly-coordinates">
          {draft.kind === 'import' && <label className="sw-field"><span>来源对齐层</span>
            <select value={draft.placement.sourceFloorId} onChange={event => {
              const sourceFloorId = event.currentTarget.value
              setDraft({ ...draft, placement: { ...draft.placement, sourceFloorId } })
            }}>{draft.source.floors.toSorted((a, b) => a.index - b.index).map(floor => <option key={floor.id} value={floor.id}>{floor.name}</option>)}</select>
          </label>}
          <label className="sw-field"><span>目标对齐层</span>
            <select value={targetFloor.id} disabled={draft.kind === 'move'} onChange={event => {
              const id = event.currentTarget.value
              changePlacement({ floorId: id, anchorMm: initialAnchor(doc, id) })
            }}>{doc.floors.toSorted((a, b) => a.index - b.index).map(floor => <option value={floor.id} key={floor.id}>{floor.name}</option>)}</select>
          </label>
          <CoordinateField label="落点 X" mm={draft.placement.anchorMm.x} onChange={x => changePlacement({ anchorMm: { ...draft.placement.anchorMm, x } })} />
          <CoordinateField label="落点 Y" mm={draft.placement.anchorMm.y} onChange={y => changePlacement({ anchorMm: { ...draft.placement.anchorMm, y } })} />
          <label className="sw-field"><span>顺时针旋转</span><select value={draft.placement.quarterTurns}
            onChange={event => changePlacement({ quarterTurns: directions[event.currentTarget.selectedIndex] })}>
            {directions.map(turn => <option value={turn} key={turn}>{turn * 90}°</option>)}
          </select></label>
        </div>}
        {draft.kind === 'import' && <div className="sw-assembly-options">
          <label className="sw-check"><input type="checkbox" checked={!!draft.placement.includeBaseGround}
            onChange={event => setDraft({ ...draft, placement: { ...draft.placement, includeBaseGround: event.currentTarget.checked } })} />带入来源地图的整幅底板地面</label>
          <p>图层、房间地面和局部地形随建筑复制。底图、跨图入口和地图脚本留在来源地图。</p>
        </div>}
        {draft.kind === 'update' && <fieldset className="sw-assembly-options">
          <legend>布景更新方式</legend>
          <label className="sw-check"><input type="radio" name={`${titleId}-scenery`} checked={draft.sceneryMode === 'keep-local'}
            disabled={!!keepIssue} onChange={() => changeSceneryMode('keep-local')} />保留本地布景</label>
          <label className="sw-check"><input type="radio" name={`${titleId}-scenery`} checked={draft.sceneryMode === 'source'}
            onChange={() => changeSceneryMode('source')} />使用来源布景</label>
          <p>{keepIssue ?? '保留本地新增、修改和删除的招牌、注记、摆件与棋子。房间、楼梯和照明随来源更新。'}</p>
          {!!updating?.scenery && plan?.sceneryChanges && <SceneryChanges changes={plan.sceneryChanges} mode={draft.sceneryMode} />}
        </fieldset>}
        {draft.kind !== 'update' && <p>点选落点，或输入坐标精确定位。楼层以毫米高程对齐。</p>}
        <MapPreview key={targetFloor.id} label={draft.kind === 'update' ? '原位更新预览' : '建筑落点预览'} view={previewView} fit={previewView.boundsMm}
          outline={plan?.outline} marker={draft.placement.anchorMm} onGesture={canEdit && draft.kind !== 'update' ? (_, point, phase) => {
            if (phase === 'end') changePlacement({ anchorMm: { x: Math.round(point.x), y: Math.round(point.y) } })
          } : undefined} />
        {plan?.outline && <p className="sw-assembly-measure" role="status">{formatSize(plan.outline.width, plan.outline.height, getTacticalGrid(doc), 'm')} · {plan.floors} 层</p>}
        {plan?.error && <p className="sw-error-banner" role="alert">{plan.error}</p>}
        {draft.kind === 'update' && confirmUpdate && <p role="status">{draft.sceneryMode === 'keep-local'
          ? '更新将保留预览列出的本地布景，并替换组内其他内容。一次撤销可恢复当前版本。'
          : '更新将替换组内本地布景、结构和子建筑。可先把新版放成独立副本，或更新后用撤销恢复。'}</p>}
        <div className="sw-actions">
          <button type="submit" className="sw-button sw-button-primary" disabled={!plan?.doc}>
            {draft.kind === 'update' ? !confirmUpdate ? '接受来源新版'
              : draft.sceneryMode === 'keep-local' ? '确认更新并保留布景' : '确认替换本地版本' : labels[draft.kind]}
          </button>
          {draft.kind === 'update' && <button type="button" className="sw-button" onClick={() => keepBoth(draft)}>新版另存为副本</button>}
          <button type="button" className="sw-button" onClick={() => { setDraft(null); setConfirmUpdate(false); clearFeedback() }}>取消</button>
        </div>
      </fieldset>
    </form>}

    {groups.length > 0 && <ul className="sw-assembly-list" aria-label="已放置建筑">
      {groups.map(group => {
        const floors = getAssemblyFloors(doc, group.id)
        const source = maps.find(map => map.id === group.source?.mapId)
        const updated = source && group.source?.updatedAt !== undefined && source.updatedAt > group.source.updatedAt
        const parent = group.parentId && groupsById.get(group.parentId)
        const confirming = confirmation?.id === group.id ? confirmation.kind : undefined
        return <li className="sw-assembly-row" key={group.id} aria-label={group.name}>
          <div className="sw-assembly-title"><Box size={17} aria-hidden="true" /><div>
            <h4>{group.name}</h4>
            <p>{parent ? `位于 ${parent.name} · ` : ''}{floors.length} 层 · {group.quarterTurns * 90}°</p>
            {updated && <p>来源地图有更新。此建筑保留本地编辑。</p>}
          </div></div>
          <div className="sw-actions">
            {floors.length > 1 ? <FloorPicker floors={floors} activeFloorId={floorId} fallbackFloorId={group.floorId} disabled={!canEdit}
              onEnter={destination => enter(group, destination)} />
              : <button type="button" className="sw-button" disabled={!canEdit} onClick={() => enter(group, group.floorId)}>
                <ArrowUpRight size={14} aria-hidden="true" /> 进入内部编辑
              </button>}
            <button type="button" className="sw-button" disabled={!canEdit} onClick={() => edit(group, 'move')}><Move size={14} aria-hidden="true" /> 移动 / 旋转</button>
            <button type="button" className="sw-button" disabled={!canEdit} onClick={() => edit(group, 'copy')}><Copy size={14} aria-hidden="true" /> 复制</button>
            <button type="button" className="sw-button" disabled={!canEdit} onClick={() => confirm(group, 'detach')}>拆成地图</button>
            <button type="button" className="sw-button sw-button-danger" disabled={!canEdit} onClick={() => confirm(group, 'remove')}>
              <Trash2 size={14} aria-hidden="true" /> 删除建筑
            </button>
            {updated && <button type="button" className="sw-button" disabled={!canEdit || source.packId !== doc.packId}
              onClick={() => { void openSource(source, group) }}>预览来源新版</button>}
          </div>
          {confirming === 'detach' && <form className="sw-assembly-confirm" onSubmit={event => { event.preventDefault(); void detach(group.id, false) }}>
            <label className="sw-field"><span>独立地图名称</span><input type="text" value={detachName} onChange={event => setDetachName(event.currentTarget.value)}
              maxLength={100} required disabled={!canEdit} /></label>
            <div className="sw-actions">
              <button type="submit" className="sw-button sw-button-primary" disabled={!canEdit || !detachName.trim()}>保存独立地图</button>
              <button type="button" className="sw-button" disabled={!canEdit || !detachName.trim()} onClick={() => { void detach(group.id, true) }}>
                <Download size={14} aria-hidden="true" /> 下载地图包
              </button>
              <button type="button" className="sw-button" disabled={!canEdit} onClick={() => setConfirmation(null)}>取消</button>
            </div>
          </form>}
          {confirming === 'remove' && <div className="sw-assembly-confirm">
            <p>从本图移除「{group.name}」及组内内容？</p>
            <div className="sw-actions">
              <button type="button" className="sw-button sw-button-danger" disabled={!canEdit} onClick={() => { void remove(group) }}>确认删除建筑</button>
              <button type="button" className="sw-button" disabled={!canEdit} onClick={() => setConfirmation(null)}>取消</button>
            </div>
          </div>}
        </li>
      })}
    </ul>}
    {pending && <p role="status">正在处理建筑地图…</p>}
    {error && <p className="sw-error-banner" role="alert">{error}</p>}
    {status && <p className="sw-assembly-measure" role="status">{status}</p>}
  </section>
}

function SceneryChanges({ changes, mode }: { changes: AssemblySceneryChange[]; mode: AssemblySceneryMode }) {
  if (!changes.length) return <p>本次更新没有布景差异。</p>
  return <details className="sw-assembly-scenery" open>
    <summary>布景变更 · {changes.length} 项</summary>
    <ul aria-label="布景变更">
      {changes.map((change, index) => <li key={`${change.kind}-${change.id}-${index}`}>
        <strong>{change.name}</strong> · {sceneryKinds[change.kind]}
        {change.local && <span> · 本地{sceneryActions[change.local]}{sceneryOutcome(change, mode)}</span>}
        {change.source && <span> · 来源{sceneryActions[change.source]}{change.sourceName && `为「${change.sourceName}」`}</span>}
        {change.private && <span> · 更新后仅主持人可见</span>}
      </li>)}
    </ul>
  </details>
}

function sceneryOutcome(change: AssemblySceneryChange, mode: AssemblySceneryMode): string {
  if (mode === 'keep-local') return '将保留'
  if (change.local === 'removed') return '，将恢复来源对象'
  if (change.local === 'added' || change.source === 'removed') return '将移除'
  return '将被来源替换'
}

function FloorPicker({ floors, activeFloorId, fallbackFloorId, disabled, onEnter }: {
  floors: { id: Id; name: string }[]; activeFloorId: Id; fallbackFloorId: Id; disabled: boolean; onEnter: (id: Id) => void
}) {
  const [picked, setPicked] = useState<Id>()
  const floor = floors.find(item => item.id === picked)?.id ?? floors.find(item => item.id === activeFloorId)?.id ?? fallbackFloorId
  return <div className="sw-assembly-enter">
    <select aria-label="编辑楼层" value={floor} disabled={disabled} onChange={event => setPicked(event.currentTarget.value)}>
      {floors.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
    </select>
    <button type="button" className="sw-button" disabled={disabled} onClick={() => onEnter(floor)}><ArrowUpRight size={14} aria-hidden="true" /> 进入内部编辑</button>
  </div>
}
