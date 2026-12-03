import { WorkspaceReview } from '../workspace/WorkspacePresentation'
import { useId, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { SizeMm } from '../../shared/model/scene'
import type { InteriorPreview } from '../../application/workspace/workspace'
import { DEFAULT_INTERIOR_CORRIDOR_ID, interiorApproachMarginMm, interiorProgramSchema, type InteriorLayoutParameters, type InteriorProgram } from '../../shared/generation/domains/interior/contracts'
import InteriorProgramFields from './InteriorProgramFields'
import './terrain-generation.css'
import './interior-generation.css'

import type { InteriorGenerationUiRequest } from '../../application/workspace/generation-intent.js'
export type { InteriorGenerationUiRequest } from '../../application/workspace/generation-intent.js'
const initialRooms = (): InteriorLayoutParameters['rooms'] => [
  { id: 'room-1', purpose: '公共室', minAreaMm2: 0, maxAreaMm2: 0, minClearSideMm: 0 },
  { id: 'room-2', purpose: '储藏室', minAreaMm2: 0, maxAreaMm2: 0, minClearSideMm: 0 },
]
const mm = (metres: string) => Math.round(Number(metres) * 1000)
const squareMm = (metres: string) => Math.round(Number(metres) * 1_000_000)

/** Business parameters only. The host owns immutable candidates and saving. */
export default function InteriorGenerationPanel({ busy, disabled, error, candidate, dirty, canvasSize, onGenerate, onAdopt, onCancel, onChange }: {
  busy: boolean; disabled: boolean; error: string | null; candidate: InteriorPreview | null; dirty: boolean; canvasSize?: SizeMm
  onGenerate: (input: InteriorGenerationUiRequest) => void | Promise<void>
  onAdopt: () => void | Promise<void>; onCancel: () => void; onChange: () => void
}) {
  const [title, setTitle] = useState('室内布局'), [seed, setSeed] = useState('interior-1')
  const [standaloneWidth, setWidthMm] = useState(12000), [standaloneHeight, setHeightMm] = useState(8000), [wallThicknessMm, setWallThicknessMm] = useState(200)
  const [rooms, setRooms] = useState(initialRooms), [relations, setRelations] = useState<InteriorLayoutParameters['relations']>([])
  const [corridor, setCorridor] = useState<InteriorLayoutParameters['corridor']>({ axis: 'none', clearWidthMm: 1500 })
  const [arrangement, setArrangement] = useState<InteriorGenerationUiRequest['arrangement']>({ doors: true, entrance: true, furniture: true, doorWidthMm: 1100, clearWidthMm: 900 })
  const [program, setProgram] = useState<InteriorProgram>({})
  const nextRoom = useRef(3)
  const validationId = useId()
  const locked = busy || disabled
  const change = (apply: () => void) => { if (locked) return; onChange(); apply() }
  const updateRoom = (id: string, patch: Partial<InteriorLayoutParameters['rooms'][number]>) => change(() => setRooms(current => current.map(room => room.id === id ? { ...room, ...patch } : room)))
  const updateRelation = (index: number, patch: Partial<InteriorLayoutParameters['relations'][number]>) => change(() => setRelations(current => current.map((relation, at) => at === index ? { ...relation, ...patch } : relation)))
  const widthMm = canvasSize?.width ?? standaloneWidth, heightMm = canvasSize?.height ?? standaloneHeight
  const specifiedEntries = !!program.entrances?.length, specifiedDoors = !!program.connections?.length
  const allowProgram = specifiedEntries || specifiedDoors || !!program.furnishings?.length || !!program.roomLabels || program.exteriorWindows === true
  const requestedProgram: InteriorProgram | undefined = allowProgram ? {
    ...(specifiedEntries ? { entrances: program.entrances!.map(({ widthMm, side, ...row }) => ({ ...row, ...(widthMm !== undefined ? { widthMm } : {}), ...(side ? { side } : {}) })) } : {}),
    ...(specifiedDoors ? { connections: program.connections!.map(({ widthMm, ...row }) => ({ ...row, ...(widthMm !== undefined ? { widthMm } : {}) })) } : {}),
    ...(program.furnishings?.length ? { furnishings: program.furnishings.map(({ seatingGroups, counterNextTo, roomId }) => ({ roomId,
      ...(seatingGroups ? { seatingGroups } : {}), ...(counterNextTo ? { counterNextTo } : {}) })) } : {}),
    ...(program.roomLabels ? { roomLabels: true } : {}),
    ...(program.exteriorWindows !== undefined ? { exteriorWindows: program.exteriorWindows } : {}),
  } : undefined
  const { entranceRoomRequirementId, ...unassigned } = arrangement
  const requestedArrangement = { ...unassigned, doors: arrangement.doors || specifiedDoors, entrance: arrangement.entrance || specifiedEntries,
    furniture: arrangement.furniture || !!program.furnishings?.length, ...(!specifiedEntries && entranceRoomRequirementId ? { entranceRoomRequirementId } : {}) }
  const removeSpace = (id: string) => setProgram(current => ({ ...current,
    entrances: current.entrances?.filter(item => item.roomId !== id), connections: current.connections?.filter(item => item.a !== id && item.b !== id),
    furnishings: current.furnishings?.filter(item => item.roomId !== id && (item.counterNextTo !== id || item.seatingGroups))
      .map(item => item.counterNextTo === id ? { roomId: item.roomId, seatingGroups: item.seatingGroups } : item),
  }))
  const removeRoom = (id: string) => change(() => {
    setRooms(current => current.filter(item => item.id !== id))
    setRelations(current => current.filter(item => item.a !== id && item.b !== id))
    removeSpace(id)
    if (arrangement.entranceRoomRequirementId === id) {
      const { entranceRoomRequirementId: _removed, ...rest } = arrangement
      setArrangement(rest)
    }
  })
  const wallInset = 2 * Math.ceil(wallThicknessMm / 2) + wallThicknessMm + 2 * interiorApproachMarginMm(requestedProgram, arrangement.clearWidthMm)
  const innerWidth = widthMm - wallInset, innerHeight = heightMm - wallInset
  const usableArea = Math.max(1, innerWidth * innerHeight)
  const roomRequirements = rooms.map(room => ({ ...room, purpose: room.purpose.trim(),
    minAreaMm2: room.minAreaMm2 || Math.min(8_000_000, Math.max(1, Math.floor(usableArea / (rooms.length * 3)))),
    maxAreaMm2: room.maxAreaMm2 || usableArea,
    minClearSideMm: room.minClearSideMm || Math.max(1, Math.min(2000, Math.floor(Math.min(innerWidth, innerHeight) / Math.sqrt(rooms.length)))),
  }))
  const cleanSeed = seed.trim(), cleanTitle = title.trim()
  const validationReason = (() => {
    if (!cleanTitle || cleanTitle.length > 120) return '请填写工程名称，最多120个字符。'
    if (!cleanSeed || cleanSeed.length > 128) return '请填写生成种子，最多128个字符。'
    if (![widthMm, heightMm].every(value => Number.isSafeInteger(value) && value >= 1000 && value <= 200000)) return '建筑宽和高须为1–200米，请调整建筑尺寸。'
    if (!(Number.isSafeInteger(wallThicknessMm) && wallThicknessMm > 0 && wallThicknessMm <= 2000)) return '墙厚须大于0且不超过200厘米，请调整墙厚。'
    for (const [index, room] of roomRequirements.entries()) {
      if (!room.purpose.trim() || room.purpose.length > 120) return `请填写房间${index + 1}的用途，最多120个字符。`
      if (![room.minAreaMm2, room.maxAreaMm2].every(value => Number.isSafeInteger(value) && value > 0)) return `房间${index + 1}的最小、最大净面积须大于0，请调整面积要求。`
      if (!(Number.isSafeInteger(room.minClearSideMm) && room.minClearSideMm > 0)) return `房间${index + 1}的最小净边长须大于0，请调整净边长。`
      if (room.maxAreaMm2 < room.minAreaMm2) return `房间${index + 1}的最大净面积小于最小净面积，请调整其中一个面积要求。`
    }
    if (roomRequirements.reduce((total, room) => total + room.minAreaMm2, 0) > usableArea
      || roomRequirements.some(room => room.minClearSideMm > Math.min(innerWidth, innerHeight))) return '可用净空间不足。请扩大占地，或降低房间的最小净面积和净边长。'
    if (roomRequirements.length === 1 && corridor.axis === 'none' && roomRequirements[0].maxAreaMm2 < usableArea) {
      return `单间将占满所选范围（净面积 ${(usableArea / 1_000_000).toFixed(1)} 平方米）。请缩小占地或提高房间最大净面积。`
    }
    for (const [index, relation] of relations.entries()) {
      if (relation.a === relation.b) return `关系${index + 1}选择了同一个房间，请选择两个不同房间。`
      if (!(relation.minimumSharedWallMm >= 0 && Number.isSafeInteger(relation.minimumSharedWallMm))) return `关系${index + 1}的最小共墙长度须为非负数，请调整共墙长度。`
    }
    if (!(Number.isSafeInteger(corridor.clearWidthMm) && corridor.clearWidthMm > 0 && corridor.clearWidthMm <= 1_000_000)) return corridor.axis === 'none' ? '走廊净宽须大于0且不超过1000米，请先选择横向或纵向走廊后调整净宽。' : '走廊净宽须大于0且不超过1000米，请调整净宽。'
    if (!(Number.isSafeInteger(arrangement.doorWidthMm) && arrangement.doorWidthMm > 0 && arrangement.doorWidthMm <= 5000)) return '建议门宽须大于0且不超过5米，请调整门宽。'
    if (!(Number.isSafeInteger(arrangement.clearWidthMm) && arrangement.clearWidthMm > 0 && arrangement.clearWidthMm <= 5000)) return '建议通路净宽须大于0且不超过5米，请调整净宽。'
    if (requestedProgram && !interiorProgramSchema.safeParse(requestedProgram).success) return '请检查外门、内门的净宽和家具组数。'
    return null
  })()
  const valid = validationReason === null
  const feedback = error && <><p className="asset-error" role="alert">{error}</p><p className="asset-muted">请按提示修改参数后重新预览，或选择「取消室内布局」返回当前工程。</p></>
  const cancelAction = <button className="secondary asset-wide" disabled={disabled} onClick={onCancel}>取消室内布局</button>
  return <section className="terrain-generation-panel interior-generation-panel" aria-label="室内布局生成">
    <h2>室内布局</h2>
    {dirty && !busy && !candidate && !error && <p className="terrain-generation-notice" role="status">参数已修改，请预览当前设置。当前工程尚未改变。</p>}
    <form onSubmit={event => { event.preventDefault(); if (valid && !locked) void onGenerate({ title: cleanTitle, widthMm, heightMm, seed: cleanSeed,
      wallThicknessMm, rooms: roomRequirements, relations, corridor, arrangement: requestedArrangement, ...(requestedProgram ? { program: requestedProgram } : {}) }) }}>
      <fieldset className="generation-form-fields" disabled={locked}>
        <div className="generation-creative-fields">
          <div className="generation-room-count">
            <span>房间数量</span>
            <div className="generation-room-stepper" role="group" aria-label="房间数量">
              <button className="secondary" type="button" aria-label="减少一间房" disabled={rooms.length <= 1} onClick={() => removeRoom(rooms[rooms.length - 1].id)}><Minus size={15} aria-hidden="true"/></button>
              <span aria-live="polite">{rooms.length} 间</span>
              <button className="secondary" type="button" aria-label="增加房间" disabled={rooms.length >= 24} onClick={() => change(() => { const id = `room-${nextRoom.current++}`; setRooms(current => [...current, { id, purpose: `房间 ${current.length + 1}`, minAreaMm2: 0, maxAreaMm2: 0, minClearSideMm: 0 }]) })}><Plus size={15} aria-hidden="true"/></button>
            </div>
          </div>
          <label>主房间用途<input aria-label="房间1用途" value={rooms[0].purpose} maxLength={120} onChange={event => updateRoom(rooms[0].id, { purpose: event.target.value })}/></label>
        </div>
        {!candidate && validationReason && <p id={validationId} className="asset-form-error" role="status">{validationReason}</p>}
        <button className="primary asset-wide generation-preview-button" type="submit" disabled={!valid} aria-describedby={!candidate && validationReason ? validationId : undefined}>{busy ? '正在生成室内布局…' : '预览室内布局'}</button>
        <details className="workspace-advanced generation-advanced">
          <summary>高级与精细参数</summary>
          <div className="generation-advanced-fields">
            <p className="asset-muted">首次生成按房间用途选石板或木板，再按实际空间建议门和家具并检查通路净空。候选详情会说明布置缺项，保存后可继续编辑。</p>
            {!canvasSize && <>
              <label>工程名称<input aria-label="室内工程名称" value={title} maxLength={120} onChange={event => change(() => setTitle(event.target.value))}/></label>
              <div className="interior-field-pair">
                <label>建筑宽（米）<input aria-label="室内建筑宽米" type="number" min="1" max="200" step="0.1" value={widthMm / 1000} onChange={event => change(() => setWidthMm(mm(event.target.value)))}/></label>
                <label>建筑高（米）<input aria-label="室内建筑高米" type="number" min="1" max="200" step="0.1" value={heightMm / 1000} onChange={event => change(() => setHeightMm(mm(event.target.value)))}/></label>
              </div>
            </>}
            <label>墙厚（厘米）<input aria-label="室内墙厚厘米" type="number" min="0.1" max="200" step="0.1" value={wallThicknessMm / 10} onChange={event => change(() => setWallThicknessMm(Math.round(Number(event.target.value) * 10)))}/></label>
            <label>生成种子<input aria-label="室内生成种子" value={seed} maxLength={128} onChange={event => change(() => setSeed(event.target.value))}/></label>
            {rooms.map((room, index) => <fieldset className="interior-room-requirement" key={room.id}>
              <legend>房间 {index + 1}</legend>
              {index > 0 && <label>房间 {index + 1} 用途<input aria-label={`房间${index + 1}用途`} value={room.purpose} maxLength={120} onChange={event => updateRoom(room.id, { purpose: event.target.value })}/></label>}
              <div className="interior-field-pair">
                <label>最小净面积（平方米）<input aria-label={`房间${index + 1}最小面积`} type="number" min="0.1" step="0.1" placeholder={String(roomRequirements[index].minAreaMm2 / 1_000_000)} value={room.minAreaMm2 ? room.minAreaMm2 / 1_000_000 : ''} onChange={event => updateRoom(room.id, { minAreaMm2: squareMm(event.target.value) })}/></label>
                <label>最大净面积（平方米）<input aria-label={`房间${index + 1}最大面积`} type="number" min="0.1" step="0.1" placeholder={String(roomRequirements[index].maxAreaMm2 / 1_000_000)} value={room.maxAreaMm2 ? room.maxAreaMm2 / 1_000_000 : ''} onChange={event => updateRoom(room.id, { maxAreaMm2: squareMm(event.target.value) })}/></label>
              </div>
              <label>最小净边长（米）<input aria-label={`房间${index + 1}最小净边长`} type="number" min="0.1" step="0.1" placeholder={String(roomRequirements[index].minClearSideMm / 1000)} value={room.minClearSideMm ? room.minClearSideMm / 1000 : ''} onChange={event => updateRoom(room.id, { minClearSideMm: mm(event.target.value) })}/></label>
              <button className="secondary" type="button" disabled={rooms.length <= 1} onClick={() => removeRoom(room.id)}>移除房间 {index + 1}</button>
            </fieldset>)}
            <h3>房间关系</h3>
            {!relations.length && <p className="asset-muted">未指定关系时，按面积与净边长安排。</p>}
            {relations.map((relation, index) => <fieldset key={index} className="interior-room-requirement"><legend>关系 {index + 1}</legend>
              <label>房间<select aria-label={`关系${index + 1}房间一`} value={relation.a} onChange={event => updateRelation(index, { a: event.target.value })}>{rooms.map((room, at) => <option key={room.id} value={room.id}>{at + 1} · {room.purpose}</option>)}</select></label>
              <label>与<select aria-label={`关系${index + 1}房间二`} value={relation.b} onChange={event => updateRelation(index, { b: event.target.value })}>{rooms.map((room, at) => <option key={room.id} value={room.id}>{at + 1} · {room.purpose}</option>)}</select></label>
              <label>要求<select aria-label={`关系${index + 1}要求`} value={relation.kind} onChange={event => updateRelation(index, { kind: event.target.value as InteriorLayoutParameters['relations'][number]['kind'] })}><option value="adjacent">必须共墙相邻</option><option value="separate">不得直接相邻</option><option value="no-direct-connection">不安排两房间之间的门</option></select></label>
              {relation.kind === 'adjacent' && <label>最小共墙长度（米）<input aria-label={`关系${index + 1}共墙长度`} type="number" min="0.1" step="0.1" value={relation.minimumSharedWallMm / 1000} onChange={event => updateRelation(index, { minimumSharedWallMm: mm(event.target.value) })}/></label>}
              <button className="secondary" type="button" onClick={() => change(() => setRelations(current => current.filter((_, at) => at !== index)))}>移除关系 {index + 1}</button>
            </fieldset>)}
            <button className="secondary asset-wide" type="button" disabled={rooms.length < 2 || relations.length >= 256} onClick={() => change(() => setRelations(current => [...current, { a: rooms[0].id, b: rooms[1].id, kind: 'adjacent', minimumSharedWallMm: 1000 }]))}>增加房间关系</button>
            <label>走廊<select aria-label="室内走廊方向" value={corridor.axis} onChange={event => change(() => {
              const axis = event.target.value as InteriorLayoutParameters['corridor']['axis']
              if (axis === 'none') removeSpace(DEFAULT_INTERIOR_CORRIDOR_ID)
              setCorridor(current => ({ ...current, axis }))
            })}><option value="none">不单独安排走廊</option><option value="horizontal">横向走廊</option><option value="vertical">纵向走廊</option></select></label>
            {corridor.axis !== 'none' && <label>走廊净宽（米）<input aria-label="室内走廊净宽米" type="number" min="0.1" step="0.1" value={corridor.clearWidthMm / 1000} onChange={event => change(() => setCorridor(current => ({ ...current, clearWidthMm: mm(event.target.value) })))}/></label>}
            <fieldset className="interior-arrangement"><legend>首次布置建议</legend>
              <label><input aria-label="自动安排房间门" type="checkbox" disabled={specifiedDoors} checked={requestedArrangement.doors} onChange={event => change(() => setArrangement(current => ({ ...current, doors: event.target.checked })))}/>安排房间之间的门</label>
              <label><input aria-label="自动安排建筑入口" type="checkbox" disabled={specifiedEntries} checked={requestedArrangement.entrance} onChange={event => change(() => setArrangement(current => { const { entranceRoomRequirementId, ...rest } = current; return event.target.checked ? { ...current, entrance: true } : { ...rest, entrance: false } }))}/>{specifiedEntries ? '按指定入口安排外门' : '安排一个对外入口'}</label>
              {arrangement.entrance && !specifiedEntries && <><label>入口通向<select aria-label="室内入口房间" value={arrangement.entranceRoomRequirementId ?? ''} onChange={event => change(() => setArrangement(current => { const { entranceRoomRequirementId: _previous, ...rest } = current; return event.target.value ? { ...rest, entranceRoomRequirementId: event.target.value } : rest }))}><option value="">自动选择外墙</option>{rooms.map((room, index) => <option key={room.id} value={room.id}>{index + 1} · {room.purpose}</option>)}</select></label><p className="asset-muted">指定房间须有足宽外门。仅约束首次生成，保存后仍可手工修改。</p></>}
              <label><input aria-label="自动安排用途家具" type="checkbox" disabled={!!program.furnishings?.length} checked={requestedArrangement.furniture} onChange={event => change(() => setArrangement(current => ({ ...current, furniture: event.target.checked })))}/>按用途和空间安排家具</label>
              <label>建议门宽（米）<input aria-label="室内建议门宽米" type="number" min="0.1" max="5" step="0.1" value={arrangement.doorWidthMm / 1000} onChange={event => change(() => setArrangement(current => ({ ...current, doorWidthMm: mm(event.target.value) })))}/></label>
              <label>建议通路净宽（米）<input aria-label="室内建议通路净宽米" type="number" min="0.1" max="5" step="0.1" value={arrangement.clearWidthMm / 1000} onChange={event => change(() => setArrangement(current => ({ ...current, clearWidthMm: mm(event.target.value) })))}/></label>
              <p className="asset-muted">空间不足时保留合法布局并列出未完成建议。生成后的编辑不会强制维持这些建议。</p>
            </fieldset>
            <InteriorProgramFields rooms={rooms} corridor={corridor} value={program} onChange={value => change(() => setProgram(value))}/>
          </div>
        </details>
      </fieldset>
    </form>
    {!candidate && feedback}
    {candidate && <WorkspaceReview><div className="interior-generation-panel workspace-review-panel">{feedback}<div className="interior-candidate" aria-label="室内布局候选摘要"><div className="workspace-review-body"><h3>候选 · {candidate.layout.rooms.length} 个房间</h3>
      <p>{candidate.layout.corridors.length ? '包含独立走廊。' : ''}画布展示完整候选，当前工程尚未改变。</p>
      <ul>{candidate.layout.rooms.map(room => <li key={room.requirementId}>{candidate.input.parameters.rooms.find(item => item.id === room.requirementId)?.purpose ?? '房间'} · 净面积 {(room.clearAreaMm2 / 1_000_000).toFixed(1)} 平方米</li>)}</ul>
      <p aria-label="室内首次布置结果">实际安排 {candidate.report.connectivity.openingIds.length} 扇门、{Object.values(candidate.project.document.openings).filter(row => row.kind === 'window').length} 扇窗、{Object.keys(candidate.project.document.props).length} 件家具。{candidate.report.connectivity.routes.filter(route => route.status === 'clear').length}/{candidate.report.connectivity.routes.length} 条建议通路通过净空检查。</p>
      {candidate.report.connectivity.entrances?.length ? <ul aria-label="室内入口结果">{candidate.report.connectivity.entrances.map(entry => <li key={entry.openingId}>{entry.role === 'main' ? '主入口' : '辅助入口'} · {candidate.project.document.rooms[entry.roomId].purpose}</li>)}</ul>
        : candidate.report.connectivity.entranceOpeningId && <p aria-label="室内入口结果">对外入口通向 {candidate.project.document.rooms[candidate.report.connectivity.routes.find(route => route.openingId === candidate.report.connectivity.entranceOpeningId && route.fromRoomId === null)?.toRoomId ?? '']?.purpose ?? '房间'}。{candidate.input.parameters.arrangement.entranceRoomRequirementId ? '已按指定房间安排。' : '按可用外墙自动选择。'}</p>}
      {candidate.report.furnishing.rooms.filter(room => room.seatingGroups?.length || room.counterId).map(room => <p key={room.roomId}>{candidate.project.document.rooms[room.roomId].purpose} · {room.seatingGroups?.length ? `${room.seatingGroups.length} 组完整桌椅` : ''}{room.counterId ? ' · 已安排服务台' : ''}</p>)}
      {candidate.report.notes.length > 0 && <div aria-label="室内未完成建议"><h3>布置说明</h3><ul>{candidate.report.notes.map((note, index) => <li key={index}>{note}</li>)}</ul></div>}
      <p className="asset-muted">门、家具及通路检查反映本次生成结果。保存后可继续删改，系统不会自动恢复被删除的内容。</p>
      </div>
      <div className="workspace-review-actions">
      {!canvasSize && <><button className="primary asset-wide" disabled={busy || disabled} onClick={() => void onAdopt()}>保存为新工程</button>{cancelAction}</>}
      </div>
    </div></div></WorkspaceReview>}
    {!candidate && (dirty || busy) && cancelAction}
  </section>
}
